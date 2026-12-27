import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Client, Pool } from 'pg'

import { TeamStationClient } from '../../common/api'
import { storedGuests } from '../../common/guests'
import {
  asPostEventsBody,
  type CurrentPlay,
  type GumboPlay
} from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import type { ScoringAction } from '../../common/scoring/actions'
import { newSetup } from '../../common/scoring/lineup'
import { ScoringSession } from '../../common/scoring/session'
import { teamsOfRow } from '../../common/teamLists'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { listenScreenScopes } from '../../test/screenScopeNotices'
import { hashToken } from '../auth/tokens'
import type { Database } from '../db/database'
import { makeDatabase } from '../db/database'
import { replaceGameEvents } from '../events/eventWrite'
import { postGamePlays, readPlays } from '../events/postPlays'
import { lineupsAnswer, storedLineupsDigest } from '../events/teamLineups'
import { jsonBody } from '../jsonBody'
import { withAudit } from '../middleware/withAudit'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { drain } from '../statsBuilder/builder'
import { scheduleRoutes } from './schedule'

/**
 * Who may write a team's schedule through POST /teams/:teamId/games: an admin
 * of the team, of its division or of that division's league, or a site admin.
 */

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_schedule_route_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const PEOPLE = [
  'site',
  'owner',
  'manager',
  'teamRole',
  'member',
  'parent',
  'divisionAdmin',
  'otherDivisionAdmin',
  'leagueAdmin',
  'flagged',
  'stranger'
] as const
type Person = (typeof PEOPLE)[number]

const MESSAGE =
  'Only an admin of this team, its division or its league may schedule its games'

describe('scheduling a team’s games over HTTP', function () {
  this.timeout(60000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  const league = makeId('league')
  const spring = makeId('division')
  const fall = makeId('division')
  const hawks = makeId('team')
  const gulls = makeId('team')
  const outsiders = makeId('team')
  const fieldGame = makeId('game')
  const users = new Map<Person, number>()
  const token = (person: Person): string => `tok_schedule_${person}_0000000000`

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
    for (const person of PEOPLE) {
      const made = mintUserId(id => [...users.values()].includes(id))
      users.set(person, made.userId)
      await insertFixtureUsers(db, {
        id: userIdOfGumbo(made.userId),
        legacyId: made.legacyId,
        display_name: person,
        is_admin: person === 'site',
        login_enabled: true,
        created_at: now,
        updated_at: now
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

    await db
      .insertInto('leagues')
      .values({ id: league, name: 'League' })
      .execute()
    await db
      .insertInto('divisions')
      .values([
        {
          id: spring,
          league_id: league,
          name: 'Spring 2026',
          year: 2026,
          starts_on: '2026-03-01',
          ends_on: '2026-06-30'
        },
        {
          id: fall,
          name: 'Fall 2026',
          year: 2026,
          starts_on: '2026-09-01',
          ends_on: '2026-11-30'
        }
      ])
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: hawks, name: 'Hawks', league_id: league },
        { id: gulls, name: 'Gulls', league_id: league },
        {
          id: outsiders,
          name: 'Outsiders',
          kind: 'external',
          custodian_type: 'division',
          custodian_id: spring
        }
      ])
      .execute()
    await db
      .insertInto('division_team_parents')
      .values([
        { division_id: spring, team_id: hawks },
        { division_id: spring, team_id: gulls }
      ])
      .execute()
    // These explicit parents model an already completed ownership cutover.
    await db
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: true })
      .onConflict(oc => oc.column('key').doUpdateSet({ value: true }))
      .execute()
    await db
      .insertInto('division_teams')
      .values([
        { division_id: spring, team_id: hawks },
        { division_id: fall, team_id: hawks },
        { division_id: spring, team_id: gulls }
      ])
      .execute()
    await db
      .insertInto('memberships')
      .values([
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(user('owner')),
          team_id: hawks,
          role: 'owner'
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(user('manager')),
          team_id: hawks,
          role: 'manager'
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(user('member')),
          team_id: hawks,
          role: 'member'
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(user('flagged')),
          team_id: hawks,
          role: 'member'
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(user('parent')),
          team_id: hawks,
          role: 'member'
        }
      ])
      .execute()
    await db
      .insertInto('scope_roles')
      .values(
        (
          [
            ['teamRole', 'team', hawks],
            ['divisionAdmin', 'division', spring],
            ['otherDivisionAdmin', 'division', fall],
            ['leagueAdmin', 'league', league],
            ['owner', 'division', spring],
            ['manager', 'division', spring],
            ['teamRole', 'division', spring],
            ['otherDivisionAdmin', 'team', hawks]
          ] as const
        ).map(([person, scopeType, scopeId]) => ({
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(user(person)),
          scope_type: scopeType,
          scope_id: scopeId
        }))
      )
      .execute()
    // Every flag, on the team and everything above it: none of them is the
    // right to schedule.
    await db
      .insertInto('scope_roles')
      .values(
        (
          ['coach', 'scorekeeper', 'songkeeper', 'videographer'] as const
        ).flatMap(role =>
          (
            [
              ['team', hawks],
              ['division', spring],
              ['league', league]
            ] as const
          ).map(([scopeType, scopeId]) => ({
            id: makeId('scopeRole'),
            user_id: userIdOfGumbo(user('flagged')),
            scope_type: scopeType,
            scope_id: scopeId,
            role
          }))
        )
      )
      .execute()

    // Gulls at home to the Hawks: the Hawks' admins run the away side.
    await db
      .insertInto('games')
      .values({
        id: fieldGame,
        home_team_id: gulls,
        away_team_id: hawks,
        division_id: spring,
        start_at: new Date('2026-04-20T17:00:00Z')
      })
      .execute()

    const app = express()
    app.use(jsonBody)
    app.use(withActor(db))
    app.use(withAudit(db))
    app.use(
      '/api/v1',
      scheduleRoutes(db, { onGameWritten: gameId => written.push(gameId) })
    )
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

  /** The games the routes told the scoreboard about, in order. */
  const written: string[] = []
  let minute = 0
  const springRow = (): object => {
    minute += 1
    return {
      opponent: { name: 'Dunlins' },
      side: 'home',
      divisionId: spring,
      startAt: new Date(Date.UTC(2026, 3, 1, 17, minute)).toISOString()
    }
  }
  const fallRow = (): object => ({
    ...springRow(),
    opponent: { name: 'Demo Autumn Opponent' },
    divisionId: fall,
    startAt: new Date(Date.UTC(2026, 9, 1, 17, minute)).toISOString()
  })

  async function schedule(
    person: Person | null,
    body: unknown,
    teamId = hawks
  ): Promise<{ status: number; body: any }> {
    await db!
      .updateTable('teams')
      .set({ custodian_type: 'division', custodian_id: spring })
      .where('kind', '=', 'external')
      .where('custodian_id', 'is', null)
      .execute()
    const response = await fetch(`${base}/teams/${teamId}/games`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(person == null ? {} : { authorization: `Bearer ${token(person)}` })
      },
      body: JSON.stringify(body)
    })
    return { status: response.status, body: await response.json() }
  }

  it('answers 401 without a session', async function () {
    expect((await schedule(null, { games: [springRow()] })).status).equals(401)
  })

  it('answers 404 for a missing team and one the caller cannot see', async function () {
    expect(
      (await schedule('site', { games: [springRow()] }, makeId('team'))).status
    ).equals(404)
    expect(
      (await schedule('stranger', { games: [springRow()] })).status
    ).equals(404)
  })

  it('answers 403 to a member, a parent and somebody holding every flag', async function () {
    for (const person of ['member', 'parent', 'flagged'] as const) {
      const answer = await schedule(person, { games: [springRow()] })
      expect(answer.status, person).equals(403)
      expect(answer.body.message).equals(MESSAGE)
    }
  })

  it('publishes when the current administrator represents the host and both teams', async function () {
    for (const person of [
      'site',
      'owner',
      'manager',
      'teamRole',
      'divisionAdmin',
      'leagueAdmin'
    ] as const) {
      const answer = await schedule(person, { games: [springRow()] })
      expect(answer.status, person).equals(200)
      expect(answer.body.results[0].result, person).equals('created')
    }
  })

  it('refuses a row into a division a division admin does not administer', async function () {
    const answer = await schedule('otherDivisionAdmin', {
      games: [springRow(), fallRow()]
    })
    expect(answer.status).equals(200)
    expect(answer.body.results[0].result).equals('error')
    expect(answer.body.results[0].error.code).equals('forbidden')
    expect(answer.body.results[0].error.message).includes('Spring 2026')
    expect(answer.body.results[1].result).equals('created')
  })

  it('refuses a league admin a row into a division outside the league', async function () {
    const answer = await schedule('leagueAdmin', {
      games: [{ ...springRow(), divisionId: fall }, springRow()]
    })
    expect(answer.body.results[0].error.code).equals('forbidden')
    expect(answer.body.results[1].result).equals('created')
  })

  it('answers 400 for an external team and a malformed body', async function () {
    expect(
      (await schedule('site', { games: [springRow()] }, outsiders)).status
    ).equals(400)
    for (const body of [
      {},
      { games: [] },
      { games: Array(201).fill(springRow()) },
      'x'
    ]) {
      expect(
        (await schedule('owner', body)).status,
        JSON.stringify(body).slice(0, 40)
      ).equals(400)
    }
  })

  it('answers a mixed batch row by row, as the database holds it', async function () {
    const answer = await schedule('manager', {
      games: [
        { ...springRow(), externalId: { system: 'otherLeague', id: 'mix-1' } },
        { ...springRow(), startAt: '2026-04-01 17:00' },
        {
          ...springRow(),
          divisionId: undefined,
          startAt: '2027-04-01T17:00:00Z'
        }
      ]
    })
    expect(answer.status).equals(200)
    expect(answer.body.results.map((r: any) => r.result)).deep.equals([
      'created',
      'error',
      'error'
    ])
    expect(answer.body.results[1].error.code).equals('invalid')
    expect(answer.body.results[2].error.code).equals('noDivision')
    expect(answer.body.counts).deep.equals({
      created: 1,
      updated: 0,
      unchanged: 0,
      error: 2
    })
    const held = await db!
      .selectFrom('external_ids')
      .select(['entity_id'])
      .where('external_id', '=', 'mix-1')
      .executeTakeFirstOrThrow()
    expect(held.entity_id).equals(answer.body.results[0].gameId)
  })

  const opponentKey = (id: string): object => ({
    system: 'otherLeague',
    kind: 'opponent',
    id
  })
  const awayTeamOf = async (gameId: string): Promise<string> =>
    (
      await db!
        .selectFrom('games')
        .select(['away_team_id'])
        .where('id', '=', gameId)
        .$narrowType<{ away_team_id: string }>()
        .executeTakeFirstOrThrow()
    ).away_team_id
  const holdersOf = async (
    id: string
  ): Promise<Array<{ entity_type: string; entity_id: string }>> =>
    await db!
      .selectFrom('external_ids')
      .select(['entity_type', 'entity_id'])
      .where('system', '=', 'otherLeague')
      .where('kind', '=', 'opponent')
      .where('external_id', '=', id)
      .execute()

  it('records an opponent’s id on the external team it makes, and finds that team by it again', async function () {
    const first = await schedule('owner', {
      games: [
        {
          ...springRow(),
          opponent: { name: 'Rattlers', externalId: opponentKey('opp-1') }
        }
      ]
    })
    expect(first.body.results[0].result).equals('created')
    const rattlers = await awayTeamOf(first.body.results[0].gameId)
    expect(await holdersOf('opp-1')).deep.equals([
      { entity_type: 'team', entity_id: rattlers }
    ])

    // Another name, the same id: the same team, and no new one.
    const second = await schedule('owner', {
      games: [
        {
          ...springRow(),
          opponent: { name: 'Sidewinders', externalId: opponentKey('opp-1') }
        }
      ]
    })
    expect(second.body.results[0].result).equals('created')
    expect(await awayTeamOf(second.body.results[0].gameId)).equals(rattlers)
    const named = await db!
      .selectFrom('teams')
      .select('id')
      .where('name', '=', 'Sidewinders')
      .execute()
    expect(named).deep.equals([])
  })

  it('plays a full team holding the id, and never records one on a full team', async function () {
    await db!
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'team',
        entity_id: gulls,
        system: 'otherLeague',
        kind: 'opponent',
        external_id: 'gulls-1'
      })
      .execute()
    const answer = await schedule('owner', {
      games: [
        {
          ...springRow(),
          opponent: { name: 'Somebody', externalId: opponentKey('gulls-1') }
        },
        // The name finds the Gulls, who are full: the id stays unrecorded.
        {
          ...springRow(),
          opponent: { name: 'Gulls', externalId: opponentKey('gulls-2') }
        }
      ]
    })
    expect(answer.body.results[0].result).equals('created')
    expect(await awayTeamOf(answer.body.results[0].gameId)).equals(gulls)
    expect(answer.body.results[1].result).equals('created')
    expect(await awayTeamOf(answer.body.results[1].gameId)).equals(gulls)
    expect(await holdersOf('gulls-2')).deep.equals([])

    await db!
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'team',
        entity_id: hawks,
        system: 'otherLeague',
        kind: 'opponent',
        external_id: 'hawks-1'
      })
      .execute()
    // An id on the team itself is no opponent.
    const self = await schedule('owner', {
      games: [
        {
          ...springRow(),
          opponent: { name: 'Mirror', externalId: opponentKey('hawks-1') }
        }
      ]
    })
    expect(self.body.results[0].error).deep.equals({
      code: 'conflict',
      message: 'otherLeague hawks-1 is Hawks itself'
    })
  })

  it('leaves an id something else holds where it is', async function () {
    await db!
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'game',
        entity_id: fieldGame,
        system: 'otherLeague',
        kind: 'opponent',
        external_id: 'held-1'
      })
      .execute()
    const answer = await schedule('owner', {
      games: [
        {
          ...springRow(),
          opponent: { name: 'Strangers', externalId: opponentKey('held-1') }
        }
      ]
    })
    expect(answer.body.results[0].result).equals('created')
    const strangers = await db!
      .selectFrom('teams')
      .select(['id', 'kind'])
      .where('name', '=', 'Strangers')
      .executeTakeFirstOrThrow()
    expect(strangers.kind).equals('external')
    expect(await awayTeamOf(answer.body.results[0].gameId)).equals(strangers.id)
    expect(await holdersOf('held-1')).deep.equals([
      { entity_type: 'game', entity_id: fieldGame }
    ])
  })

  it('records the id on a matched game’s external opponent its name finds, and changes nothing else', async function () {
    const external = { ...springRow(), opponent: { name: 'Matchers' } }
    const full = { ...springRow(), opponent: { teamId: gulls } }
    const gameKey = (id: string): object => ({ system: 'otherLeague', id })
    const made = await schedule('owner', {
      games: [
        { ...external, externalId: gameKey('match-1') },
        { ...full, externalId: gameKey('match-2') }
      ]
    })
    const matched = made.body.results[0].gameId
    const matchers = await awayTeamOf(matched)

    const again = await schedule('owner', {
      games: [
        {
          ...external,
          opponent: { name: 'matchers', externalId: opponentKey('match-o1') },
          externalId: gameKey('match-1')
        },
        {
          ...full,
          opponent: { name: 'Gulls', externalId: opponentKey('match-o2') },
          externalId: gameKey('match-2')
        }
      ]
    })
    expect(again.body.results.map((r: any) => r.result)).deep.equals([
      'unchanged',
      'unchanged'
    ])
    expect(await awayTeamOf(matched)).equals(matchers)
    expect(await holdersOf('match-o1')).deep.equals([
      { entity_type: 'team', entity_id: matchers }
    ])
    expect(await holdersOf('match-o2')).deep.equals([])
  })

  it('gives a matched game the opponent its row’s name finds, and that team the id, never the placeholder', async function () {
    const held = {
      ...springRow(),
      opponent: { name: 'Placeholder X' },
      externalId: { system: 'otherLeague', id: 'placeholder-1' }
    }
    const made = await schedule('owner', { games: [held] })
    const gameId: string = made.body.results[0].gameId
    const placeholder = await awayTeamOf(gameId)
    const again = await schedule('owner', {
      games: [
        {
          ...held,
          opponent: { name: 'Rattlers', externalId: opponentKey('real-1') }
        }
      ]
    })
    expect(again.body.results[0].result).equals('updated')
    const rattlers = await db!
      .selectFrom('teams')
      .select(['id', 'kind'])
      .where('name', '=', 'Rattlers')
      .executeTakeFirstOrThrow()
    expect(rattlers.kind).equals('external')
    expect(await awayTeamOf(gameId)).equals(rattlers.id)
    expect(await holdersOf('real-1')).deep.equals([
      { entity_type: 'team', entity_id: rattlers.id }
    ])
    expect(placeholder).not.equals(rattlers.id)

    // A new game against the real opponent finds it by the id.
    const fresh = await schedule('owner', {
      games: [
        {
          ...springRow(),
          opponent: { name: 'Rattlers', externalId: opponentKey('real-1') }
        }
      ]
    })
    expect(await awayTeamOf(fresh.body.results[0].gameId)).equals(rattlers.id)
  })

  it('takes over an id whose team no longer exists', async function () {
    const orphan = makeId('externalId')
    await db!
      .insertInto('external_ids')
      .values({
        id: orphan,
        entity_type: 'team',
        entity_id: makeId('team'),
        system: 'otherLeague',
        kind: 'opponent',
        external_id: 'orphan-1'
      })
      .execute()
    const answer = await schedule('owner', {
      games: [
        {
          ...springRow(),
          opponent: { name: 'Phoenix', externalId: opponentKey('orphan-1') }
        }
      ]
    })
    expect(answer.body.results[0].result).equals('created')
    const phoenix = await awayTeamOf(answer.body.results[0].gameId)
    const rows = await db!
      .selectFrom('external_ids')
      .select(['id', 'entity_type', 'entity_id'])
      .where('external_id', '=', 'orphan-1')
      .execute()
    expect(rows).deep.equals([
      { id: orphan, entity_type: 'team', entity_id: phoenix }
    ])
  })

  it('refuses a row whose opponent id is malformed', async function () {
    const answer = await schedule('owner', {
      games: [
        { system: 'Other League', kind: 'opponent', id: 'x' },
        { system: 'otherLeague', kind: '', id: 'x' },
        { system: 'otherLeague', kind: 'opponent', id: '' }
      ].map(externalId => ({
        ...springRow(),
        opponent: { name: 'Bad Ids', externalId }
      }))
    })
    expect(answer.status).equals(200)
    expect(
      answer.body.results.map((r: any) => [r.error.code, r.error.message])
    ).deep.equals([
      [
        'invalid',
        'opponent.externalId.system must match ^[a-z][a-zA-Z0-9]{0,31}$'
      ],
      ['invalid', 'opponent.externalId.kind must be a non-empty string'],
      ['invalid', 'opponent.externalId.id must be a non-empty string']
    ])
  })

  const sidesOf = async (
    gameId: string
  ): Promise<{
    home_team_id: string
    away_team_id: string
    home_score: number | null
    away_score: number | null
  }> =>
    await db!
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id', 'home_score', 'away_score'])
      .where('id', '=', gameId)
      .$narrowType<{ home_team_id: string; away_team_id: string }>()
      .executeTakeFirstOrThrow()
  /** A Hawks home game against Dunlins, held under `id`. */
  const sidedGame = async (
    id: string
  ): Promise<{ row: object; gameId: string; dunlins: string }> => {
    const row = {
      ...springRow(),
      externalId: { system: 'otherLeague', id }
    }
    const made = await schedule('owner', { games: [row] })
    const gameId: string = made.body.results[0].gameId
    return { row, gameId, dunlins: await awayTeamOf(gameId) }
  }
  const playOn = async (gameId: string): Promise<void> => {
    const play = {
      about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
      result: { eventType: 'stolen_base', awayScore: null, homeScore: null }
    }
    await sql`insert into events (id, "gameId", "battingTeamId", gumbo)
      values (${makeId('event')}, ${gameId}, ${hawks}, ${JSON.stringify(play)}::jsonb)`.execute(
      db!
    )
  }

  let nextPlayer = 7001
  /**
   * Nine players a side saved as the scoring screen saves lineups, then
   * `after`. The away side's leadoff is returned.
   */
  const saveLineups = async (
    gameId: string,
    after: ScoringAction[] = []
  ): Promise<{ awayLeadoff: number; homeLeadoff: number }> => {
    const start = nextPlayer
    nextPlayer += 18
    await insertFixtureUsers(
      db!,
      Array.from({ length: 18 }, (_, i) => ({
        id: start + i,
        legacyId: makeId('user'),
        display_name: `Player ${i + 1}`
      }))
    )
    const game = await sidesOf(gameId)
    const teams = {
      away: { id: game.away_team_id, name: 'Away' },
      home: { id: game.home_team_id, name: 'Home' }
    }
    const roster = (first: number): Parameters<typeof newSetup>[1]['away'] =>
      Array.from({ length: 9 }, (_, i) => ({
        userId: userIdOfGumbo(first + i),
        gumboId: first + i,
        shortName: `Player ${first + i}`,
        jersey: String(i + 1)
      }))
    const setup = newSetup(teams, {
      away: roster(start),
      home: roster(start + 9)
    })
    const session = await ScoringSession.open(
      {
        load: async () => {
          const row = await db!
            .selectFrom('games')
            .selectAll()
            .where('id', '=', gameId)
            .executeTakeFirstOrThrow()
          return {
            plays: (await readPlays(db!, gameId)).map(
              play => play.gumbo as GumboPlay
            ),
            currentPlay: row.currentPlay as CurrentPlay | null,
            lineupsDigest: await storedLineupsDigest(db!, row)
          }
        },
        save: async (_id, change) => {
          const posted = await postGamePlays(
            db!,
            gameId,
            asPostEventsBody({
              ...change,
              mode: 'live',
              source: { system: 'teamstation' }
            })
          )
          return {
            plays: posted.plays.map(play => play.gumbo as GumboPlay),
            currentPlay: posted.currentPlay as CurrentPlay | null
          }
        }
      },
      gameId,
      { gamePk: gameId, teams, setup },
      { setTimer: () => null, clearTimer: () => undefined }
    )
    for (const action of [
      {
        type: 'lineup',
        kind: 'roster',
        setup,
        confirmed: ['away', 'home']
      } satisfies ScoringAction,
      ...after
    ])
      expect(session.apply(action).problems).deep.equals([])
    await session.flush()
    expect(session.problem).equals(null)
    return { awayLeadoff: start, homeLeadoff: start + 9 }
  }

  it('swaps home and away on a matched game with no plays, and announces it', async function () {
    const { row, gameId, dunlins } = await sidedGame('side-1')
    const listener = new Client({ connectionString: scratchUrl })
    await listener.connect()
    const heard: unknown[] = []
    listener.on('notification', message => {
      if (message.channel === 'game_changes' && message.payload != null) {
        heard.push(JSON.parse(message.payload))
      }
    })
    await listener.query('LISTEN game_changes')
    try {
      const announced = { game: gameId, kind: 'game' }
      const hear = async (): Promise<void> => {
        for (let tries = 0; tries < 50 && heard.length === 0; tries++) {
          await new Promise(resolve => setTimeout(resolve, 10))
        }
      }

      // The same side changes nothing, and says nothing.
      const same = await schedule('owner', {
        games: [{ ...row, side: 'home' }]
      })
      expect(same.body.results[0].result).equals('unchanged')
      await hear()
      expect(heard).deep.equals([])

      // Scores a game without plays should not have still follow their teams.
      await db!
        .updateTable('games')
        .set({ home_score: 1, away_score: 4 })
        .where('id', '=', gameId)
        .execute()
      const swapped = await schedule('owner', {
        games: [{ ...row, side: 'away' }]
      })
      expect(swapped.body.results[0]).deep.include({
        result: 'updated',
        gameId,
        status: 'scheduled'
      })
      expect(await sidesOf(gameId)).deep.equals({
        home_team_id: dunlins,
        away_team_id: hawks,
        home_score: 4,
        away_score: 1
      })
      await hear()
      expect(heard).deep.equals([announced])

      // A cancelled game with no plays swaps back.
      const back = await schedule('owner', {
        games: [{ ...row, side: 'home', status: 'cancelled' }]
      })
      expect(back.body.results[0]).deep.include({
        result: 'updated',
        status: 'cancelled'
      })
      expect(await sidesOf(gameId)).deep.include({
        home_team_id: hawks,
        away_team_id: dunlins
      })
    } finally {
      await listener.end()
    }
  })

  it('keeps the sides of a game with plays stored or under way', async function () {
    const { row, gameId, dunlins } = await sidedGame('side-2')
    const kept = { home_team_id: hawks, away_team_id: dunlins }
    await playOn(gameId)
    const stored = await schedule('owner', {
      games: [{ ...row, side: 'away' }]
    })
    expect(stored.status).equals(200)
    expect(stored.body.results[0].result).equals('unchanged')
    expect(await sidesOf(gameId)).deep.include(kept)

    // An at-bat with a pitch thrown is under way, though no play is stored
    // yet: the game is in progress, and the import leaves it as it is.
    await db!.deleteFrom('events').where('gameId', '=', gameId).execute()
    await saveLineups(gameId, [{ type: 'pitch', call: 'B' }])
    const pitched = await schedule('owner', {
      games: [{ ...row, side: 'away' }]
    })
    expect(pitched.body.results[0]).deep.include({
      result: 'unchanged',
      status: 'inProgress'
    })
    expect(await sidesOf(gameId)).deep.include(kept)

    // An at-bat TeamStation did not score is under way too. Other fields
    // still apply.
    await sql`update games set "currentPlay" = '{}'::jsonb, status = 'scheduled' where id = ${gameId}`.execute(
      db!
    )
    const outside = await schedule('owner', {
      games: [{ ...row, side: 'away', venue: 'Field 10' }]
    })
    expect(outside.body.results[0].result).equals('updated')
    expect(await sidesOf(gameId)).deep.include(kept)
  })

  it('swaps a game holding saved lineups, with its guests, and tells the scoreboard', async function () {
    const { row, gameId, dunlins } = await sidedGame('side-lineups')
    const { homeLeadoff } = await saveLineups(gameId)
    await insertFixtureUsers(db!, {
      id: 7999,
      legacyId: makeId('user'),
      display_name: 'Gus Guest'
    })
    await db!
      .updateTable('games')
      .set({ guests: { home: [7999], away: [] } })
      .where('id', '=', gameId)
      .execute()
    written.length = 0
    const swapped = await schedule('owner', {
      games: [{ ...row, side: 'away' }]
    })
    expect(swapped.body.results[0]).deep.include({
      result: 'updated',
      gameId
    })
    expect(await sidesOf(gameId)).deep.include({
      home_team_id: dunlins,
      away_team_id: hawks
    })
    const game = await db!
      .selectFrom('games')
      .select([
        'id',
        'guests',
        'home_team_id',
        'away_team_id',
        'currentPlay',
        'pregame',
        'lineups_digest',
        'play_generation'
      ])
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(storedGuests(game.guests, teamsOfRow(game))).deep.equals({
      home: [],
      away: [7999]
    })
    // The Hawks, away now, bat first.
    expect(game.currentPlay).equals(null)
    expect(
      (await lineupsAnswer(db!, game)).away.current?.batters[0]?.gumboId
    ).equals(homeLeadoff)
    expect(written).deep.equals([gameId])

    // The same side again is no write, and the scoreboard hears nothing.
    written.length = 0
    const again = await schedule('owner', {
      games: [{ ...row, side: 'away' }]
    })
    expect(again.body.results[0].result).equals('unchanged')
    expect(written).deep.equals([])
  })

  it('keeps the sides of a game between two full teams', async function () {
    const row = {
      ...springRow(),
      opponent: { teamId: gulls },
      externalId: { system: 'otherLeague', id: 'side-4' }
    }
    const made = await schedule('owner', { games: [row] })
    const gameId: string = made.body.results[0].gameId
    const answer = await schedule('owner', {
      games: [{ ...row, side: 'away' }]
    })
    expect(answer.body.results[0].result).equals('unchanged')
    expect(await sidesOf(gameId)).deep.include({
      home_team_id: hawks,
      away_team_id: gulls
    })
  })

  it('keeps the sides of a final game', async function () {
    const { row, gameId, dunlins } = await sidedGame('side-3')
    await db!
      .updateTable('games')
      .set({ status: 'final' })
      .where('id', '=', gameId)
      .execute()
    const answer = await schedule('owner', {
      games: [{ ...row, side: 'away' }]
    })
    expect(answer.body.results[0]).deep.include({
      result: 'unchanged',
      status: 'final'
    })
    expect(await sidesOf(gameId)).deep.include({
      home_team_id: hawks,
      away_team_id: dunlins
    })
  })

  const userOf = (person: Person): number => users.get(person) ?? 0
  const teamsNamed = async (
    name: string
  ): Promise<Array<{ id: string; kind: 'full' | 'external' }>> =>
    await db!
      .selectFrom('teams')
      .select(['id', 'kind'])
      .where('name', '=', name)
      .execute()
  const gamesOf = async (teamId: string): Promise<string[]> =>
    (
      await db!
        .selectFrom('games')
        .select('id')
        .where(eb =>
          eb.or([
            eb('home_team_id', '=', teamId),
            eb('away_team_id', '=', teamId)
          ])
        )
        .execute()
    ).map(game => game.id)
  /** A Hawks home game held under `key` against a new external `name`. */
  const placeholderGame = async (
    key: string,
    name: string
  ): Promise<{ row: object; gameId: string; placeholder: string }> => {
    const row = {
      ...springRow(),
      opponent: { name },
      externalId: { system: 'otherLeague', id: key }
    }
    const made = await schedule('owner', { games: [row] })
    const gameId: string = made.body.results[0].gameId
    return { row, gameId, placeholder: await awayTeamOf(gameId) }
  }
  /** A single, credited to the batter's side and to the pitcher's. */
  const single = (
    atBatIndex: number,
    halfInning: 'top' | 'bottom',
    batter: { id: number; teamId: string },
    pitcher: { id: number; teamId: string }
  ): GumboPlay => ({
    about: { atBatIndex, inning: 1, halfInning },
    result: { eventType: 'single', awayScore: 0, homeScore: 0 },
    count: { outs: 0 },
    matchup: { batter: { id: batter.id }, pitcher: { id: pitcher.id } },
    runners: [
      {
        movement: { start: null, end: '1B', isOut: false },
        details: { eventType: 'single', runner: { id: batter.id } }
      }
    ],
    credits: [
      {
        eventType: 'single',
        label: 'Single',
        teamId: batter.teamId,
        creditUserId: batter.id,
        credit: { name: 'Batter', role: 'batter', position: null }
      },
      {
        eventType: 'single',
        label: 'Pitched',
        teamId: pitcher.teamId,
        creditUserId: pitcher.id,
        credit: { name: 'Pitcher', role: 'pitcher', position: null }
      }
    ]
  })
  /**
   * A final game, 3-2 to the Hawks at home, against a placeholder: a single
   * each way, credits on both sides, a fielder and a camera key of the
   * placeholder's, and its stats built.
   */
  const finishedGame = async (
    key: string,
    name: string
  ): Promise<{ row: object; gameId: string; placeholder: string }> => {
    const made = await placeholderGame(key, name)
    const { gameId, placeholder } = made
    await db!
      .updateTable('games')
      .set({ status: 'final', home_score: 3, away_score: 2 })
      .where('id', '=', gameId)
      .execute()
    const theirs = (person: Person): { id: number; teamId: string } => ({
      id: userOf(person),
      teamId: placeholder
    })
    const ours = (person: Person): { id: number; teamId: string } => ({
      id: userOf(person),
      teamId: hawks
    })
    await replaceGameEvents(db!, {
      gameId,
      homeTeamId: hawks,
      awayTeamId: placeholder,
      plays: [
        single(0, 'top', theirs('member'), ours('owner')),
        single(1, 'bottom', ours('manager'), theirs('parent'))
      ].map(gumbo => ({ gumbo, source: 'external' as const }))
    })
    const top = await db!
      .selectFrom('events')
      .select('id')
      .where('gameId', '=', gameId)
      .where('atBatIndex', '=', 0)
      .executeTakeFirstOrThrow()
    await db!
      .insertInto('event_players')
      .values({
        id: makeId('eventPlayer'),
        event_id: top.id,
        gumbo_id: userOf('leagueAdmin'),
        team_id: placeholder,
        role: 'fielder',
        position: 'SS'
      })
      .execute()
    await db!
      .insertInto('live_streams')
      .values({
        id: makeId('liveStream'),
        game_id: gameId,
        team_id: placeholder,
        user_id: userIdOfGumbo(userOf('site')),
        key_hash: `hash_${key}`,
        key_prefix: 'prefix',
        key_cipher: 'cipher',
        opens_at: new Date()
      })
      .execute()
    await drain(db!, () => new Date())
    return made
  }
  /** Each person named by the game's rows of `table`, with their team. */
  const teamsByPerson = async (
    gameId: string,
    table: 'event_players' | 'game_player_stats'
  ): Promise<Record<string, string | null>> => {
    const rows =
      table === 'event_players'
        ? await db!
            .selectFrom('event_players')
            .innerJoin('events', 'events.id', 'event_players.event_id')
            .select([
              'event_players.gumbo_id as userId',
              'event_players.team_id as teamId'
            ])
            .where('events.gameId', '=', gameId)
            .execute()
        : await db!
            .selectFrom('game_player_stats')
            .select(['gumbo_id as userId', 'team_id as teamId'])
            .where('game_id', '=', gameId)
            .execute()
    const byPerson: Record<string, string | null> = {}
    for (const person of PEOPLE) {
      const teams = new Set(
        rows.filter(row => row.userId === userOf(person)).map(row => row.teamId)
      )
      if (teams.size > 1) throw new Error(`${person} is on two teams`)
      if (teams.size === 1) byPerson[person] = [...teams][0]
    }
    return byPerson
  }

  it('moves a final game with plays to the opponent its row now names, with everything of the old one’s', async function () {
    const { row, gameId, placeholder } = await finishedGame('final-1', 'TBD-1')
    expect(await teamsByPerson(gameId, 'game_player_stats')).deep.equals({
      member: placeholder,
      parent: placeholder,
      owner: hawks,
      manager: hawks
    })

    const answer = await schedule('owner', {
      games: [{ ...row, opponent: { name: 'Copperheads' } }]
    })
    expect(answer.body.results[0]).deep.include({
      result: 'updated',
      gameId,
      status: 'final'
    })
    const [copperheads, ...others] = await teamsNamed('Copperheads')
    expect(others).deep.equals([])
    expect(copperheads.kind).equals('external')
    expect(await sidesOf(gameId)).deep.equals({
      home_team_id: hawks,
      away_team_id: copperheads.id,
      home_score: 3,
      away_score: 2
    })

    const plays = await db!
      .selectFrom('events')
      .select(['atBatIndex', 'battingTeamId', 'gumbo'])
      .where('gameId', '=', gameId)
      .orderBy('atBatIndex')
      .execute()
    expect(plays.map(play => play.battingTeamId)).deep.equals([
      copperheads.id,
      hawks
    ])
    expect(
      plays.map(play =>
        (play.gumbo as { credits: Array<{ teamId: string }> }).credits.map(
          credit => credit.teamId
        )
      )
    ).deep.equals([
      [copperheads.id, hawks],
      [hawks, copperheads.id]
    ])
    const credits = await db!
      .selectFrom('eventCredits')
      .innerJoin('events', 'events.id', 'eventCredits.eventId')
      .select(['events.atBatIndex as atBatIndex', 'eventCredits.teamId'])
      .where('events.gameId', '=', gameId)
      .orderBy('events.atBatIndex')
      .orderBy('eventCredits.head', 'desc')
      .execute()
    expect(credits.map(credit => credit.teamId)).deep.equals([
      copperheads.id,
      hawks,
      hawks,
      copperheads.id
    ])
    expect(await teamsByPerson(gameId, 'event_players')).deep.equals({
      member: copperheads.id,
      parent: copperheads.id,
      leagueAdmin: copperheads.id,
      owner: hawks,
      manager: hawks
    })
    const stream = await db!
      .selectFrom('live_streams')
      .select('team_id')
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(stream.team_id).equals(copperheads.id)

    await drain(db!, () => new Date())
    expect(await teamsByPerson(gameId, 'game_player_stats')).deep.equals({
      member: copperheads.id,
      parent: copperheads.id,
      owner: hawks,
      manager: hawks
    })

    // The placeholder stays, with no games; nothing prunes a team.
    expect(await teamsNamed('TBD-1')).deep.equals([
      { id: placeholder, kind: 'external' }
    ])
    expect(await gamesOf(placeholder)).deep.equals([])

    // The same name again, in another case and spacing, changes nothing.
    const again = await schedule('owner', {
      games: [{ ...row, opponent: { name: '  COPPERHEADS ' } }]
    })
    expect(again.body.results[0].result).equals('unchanged')
    expect(await awayTeamOf(gameId)).equals(copperheads.id)
  })

  it('moves a game to an external team or a division team its name finds, and a full team’s game never', async function () {
    const rattlers = await teamsNamed('Rattlers')
    expect(rattlers).length(1)
    const first = await placeholderGame('found-1', 'Placeholder R')
    const toRattlers = await schedule('owner', {
      games: [{ ...first.row, opponent: { name: 'rattlers' } }]
    })
    expect(toRattlers.body.results[0].result).equals('updated')
    expect(await awayTeamOf(first.gameId)).equals(rattlers[0].id)
    expect(await teamsNamed('rattlers')).deep.equals([])
    expect(await teamsNamed('Rattlers')).deep.equals(rattlers)

    const second = await placeholderGame('found-2', 'Placeholder G')
    const toGulls = await schedule('owner', {
      games: [{ ...second.row, opponent: { name: 'Gulls' } }]
    })
    expect(toGulls.body.results[0].result).equals('updated')
    expect(await awayTeamOf(second.gameId)).equals(gulls)

    // The Gulls are a full team: their game keeps them, by name or by id.
    for (const opponent of [{ name: 'Hornets' }, { teamId: outsiders }]) {
      const kept = await schedule('owner', {
        games: [{ ...second.row, opponent }]
      })
      expect(kept.body.results[0].result).equals('unchanged')
      expect(await awayTeamOf(second.gameId)).equals(gulls)
    }
    expect(await teamsNamed('Hornets')).deep.equals([])
  })

  /** What `game_changes` carries while `act` runs, waiting for `count`. */
  const listening = async <T>(
    act: () => Promise<T>,
    count: number
  ): Promise<{ result: T; heard: unknown[] }> => {
    const listener = new Client({ connectionString: scratchUrl })
    await listener.connect()
    const heard: unknown[] = []
    listener.on('notification', message => {
      if (message.channel === 'game_changes' && message.payload != null) {
        heard.push(JSON.parse(message.payload))
      }
    })
    await listener.query('LISTEN game_changes')
    try {
      const result = await act()
      for (let tries = 0; tries < 50 && heard.length < count; tries++) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      await new Promise(resolve => setTimeout(resolve, 50))
      return { result, heard }
    } finally {
      await listener.end()
    }
  }

  it('never moves a game for a name that says its opponent is not known yet', async function () {
    const { row, gameId, placeholder } = await finishedGame(
      'undetermined-1',
      'TBD-2'
    )
    for (const name of ['TBD', 'TBA', 'To be determined', 'tbd Oct 04']) {
      const answer = await schedule('owner', {
        games: [
          {
            ...row,
            opponent: { name, externalId: opponentKey('undetermined-o1') }
          }
        ]
      })
      expect(answer.body.results[0].result, name).equals('unchanged')
      expect(await awayTeamOf(gameId), name).equals(placeholder)
      expect(await teamsNamed(name), name).deep.equals([])
    }
    // Nor does the placeholder take the id a placeholder row carried.
    expect(await holdersOf('undetermined-o1')).deep.equals([])
    expect(await teamsNamed('TBD-2')).deep.equals([
      { id: placeholder, kind: 'external' }
    ])

    // A real name still moves it.
    const named = await schedule('owner', {
      games: [{ ...row, opponent: { name: 'Cobras' } }]
    })
    expect(named.body.results[0].result).equals('updated')
    const [cobras] = await teamsNamed('Cobras')
    expect(await awayTeamOf(gameId)).equals(cobras.id)
  })

  it('refuses to move a game onto a full team that already has it', async function () {
    const { row, gameId, placeholder } = await placeholderGame(
      'twin-1',
      'Placeholder T'
    )
    const { start_at: startAt } = await db!
      .selectFrom('games')
      .select('start_at')
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
    const twin = makeId('game')
    await db!
      .insertInto('games')
      .values({
        id: twin,
        home_team_id: gulls,
        away_team_id: hawks,
        division_id: spring,
        start_at: startAt
      })
      .execute()
    const answer = await schedule('owner', {
      games: [{ ...row, opponent: { name: 'Gulls' } }]
    })
    expect(answer.body.results[0]).deep.equals({
      index: 0,
      result: 'error',
      error: { code: 'conflict', message: 'Gulls already has this game' }
    })
    expect(await awayTeamOf(gameId)).equals(placeholder)
    await db!.deleteFrom('games').where('id', '=', twin).execute()
  })

  it('keeps the opponent when the row names the team itself, applies the rest, and never guesses by a coach', async function () {
    // The team's own name, however it is written: the opponent stays.
    const own = await placeholderGame('self-0', 'Placeholder S0')
    const later = new Date(Date.UTC(2026, 4, 1, 17, minute)).toISOString()
    const answer = await schedule('owner', {
      games: [{ ...own.row, startAt: later, opponent: { name: 'hawks' } }]
    })
    expect(answer.body.results[0]).deep.include({
      result: 'updated',
      gameId: own.gameId,
      status: 'scheduled'
    })
    expect(await awayTeamOf(own.gameId)).equals(own.placeholder)
    const { start_at: moved } = await db!
      .selectFrom('games')
      .select('start_at')
      .where('id', '=', own.gameId)
      .executeTakeFirstOrThrow()
    expect(new Date(moved).toISOString()).equals(later)

    // A name ending in a team's last word is another club: a new external
    // team, never the team itself or a division team by its coach.
    for (const [index, name] of ['Coastal Hawks', 'Seaside Gulls'].entries()) {
      const { row, gameId } = await placeholderGame(
        `coach-${index}`,
        `Placeholder C${index}`
      )
      const moved = await schedule('owner', {
        games: [{ ...row, opponent: { name } }]
      })
      expect(moved.body.results[0].result, name).equals('updated')
      const [made, ...others] = await teamsNamed(name)
      expect(others, name).deep.equals([])
      expect(made.kind, name).equals('external')
      expect(await awayTeamOf(gameId), name).equals(made.id)
    }
  })

  it('renames a team its id finds to a name ending in a division team’s last word', async function () {
    const gameKey = (id: string): object => ({ system: 'otherLeague', id })
    const row = {
      ...springRow(),
      opponent: { name: 'Geckos', externalId: opponentKey('geckos-1') },
      externalId: gameKey('geckos-g1')
    }
    const made = await schedule('owner', { games: [row] })
    const gameId: string = made.body.results[0].gameId
    const geckos = await awayTeamOf(gameId)
    const renamed = {
      ...row,
      opponent: { name: 'Coastal Gulls', externalId: opponentKey('geckos-1') }
    }
    const answer = await schedule('owner', { games: [renamed] })
    expect(answer.body.results[0].result).equals('updated')
    expect(await awayTeamOf(gameId)).equals(geckos)
    expect(await teamsNamed('Coastal Gulls')).deep.equals([
      { id: geckos, kind: 'external' }
    ])
    expect(await gamesOf(gulls)).not.includes(gameId)
  })

  it('moves a held game to the team its id finds, and gives that team the row’s name, in one press', async function () {
    const gameKey = (id: string): object => ({ system: 'otherLeague', id })
    const first = await schedule('owner', {
      games: [
        {
          ...springRow(),
          opponent: { name: 'Iguanas', externalId: opponentKey('iguanas-1') },
          externalId: gameKey('iguanas-g1')
        }
      ]
    })
    const iguanas = await awayTeamOf(first.body.results[0].gameId)
    const held = await placeholderGame('iguanas-g2', 'Placeholder I')
    const named = {
      ...held.row,
      opponent: { name: 'Iguanas Club', externalId: opponentKey('iguanas-1') }
    }
    const answer = await schedule('owner', { games: [named] })
    expect(answer.body.results[0].result).equals('updated')
    expect(await awayTeamOf(held.gameId)).equals(iguanas)
    expect(await teamsNamed('Iguanas Club')).deep.equals([
      { id: iguanas, kind: 'external' }
    ])
    const again = await schedule('owner', { games: [named] })
    expect(again.body.results[0].result).equals('unchanged')
  })

  it('moves a game off an external team other schedules share rather than renaming it', async function () {
    const gameKey = (id: string): object => ({ system: 'otherLeague', id })
    const ours = {
      ...springRow(),
      opponent: { name: 'Mambas', externalId: opponentKey('mambas-a') },
      externalId: gameKey('shared-a')
    }
    const made = await schedule('owner', { games: [ours] })
    const oursId: string = made.body.results[0].gameId
    const mambas = await awayTeamOf(oursId)
    const theirs = await schedule(
      'site',
      {
        games: [
          {
            ...springRow(),
            opponent: { name: 'Mambas' },
            externalId: gameKey('shared-b')
          }
        ]
      },
      gulls
    )
    const theirsId: string = theirs.body.results[0].gameId
    expect(await awayTeamOf(theirsId)).equals(mambas)

    const answer = await schedule('owner', {
      games: [
        {
          ...ours,
          opponent: {
            name: 'Mambas Elite',
            externalId: opponentKey('mambas-a')
          }
        }
      ]
    })
    expect(answer.body.results[0].result).equals('updated')
    const [elite, ...others] = await teamsNamed('Mambas Elite')
    expect(others).deep.equals([])
    expect(elite.kind).equals('external')
    expect(await awayTeamOf(oursId)).equals(elite.id)
    expect(await teamsNamed('Mambas')).deep.equals([
      { id: mambas, kind: 'external' }
    ])
    expect(await awayTeamOf(theirsId)).equals(mambas)
    // The id stays where it was, and the same row again moves nothing back.
    expect(await holdersOf('mambas-a')).deep.equals([
      { entity_type: 'team', entity_id: mambas }
    ])
    const again = await schedule('owner', {
      games: [
        {
          ...ours,
          opponent: {
            name: 'Mambas Elite',
            externalId: opponentKey('mambas-a')
          }
        }
      ]
    })
    expect(again.body.results[0].result).equals('unchanged')
    expect(await awayTeamOf(oursId)).equals(elite.id)
  })

  it('counts a game against an open side as sharing an external team', async function () {
    const gameKey = (id: string): object => ({ system: 'otherLeague', id })
    for (const [index, side] of (['home', 'away'] as const).entries()) {
      const name = `Taipans ${side}`
      const row = {
        ...springRow(),
        opponent: { name, externalId: opponentKey(`taipans-${index}`) },
        externalId: gameKey(`taipans-g${index}`)
      }
      const made = await schedule('owner', { games: [row] })
      const taipans = await awayTeamOf(made.body.results[0].gameId)
      // The external team's own game, its opponent not known yet.
      await db!
        .insertInto('games')
        .values({
          id: makeId('game'),
          home_team_id: side === 'home' ? taipans : null,
          away_team_id: side === 'away' ? taipans : null,
          division_id: spring,
          start_at: new Date('2027-06-20T18:00:00Z')
        })
        .execute()
      const answer = await schedule('owner', {
        games: [
          {
            ...row,
            opponent: { ...row.opponent, name: `Taipans Elite ${side}` }
          }
        ]
      })
      expect(answer.body.results[0].result, side).equals('updated')
      expect(await teamsNamed(name), side).deep.equals([
        { id: taipans, kind: 'external' }
      ])
      expect(await awayTeamOf(made.body.results[0].gameId), side).not.equals(
        taipans
      )
    }
  })

  it('finds by name, not by its id, an opponent other teams’ games share, and a second press moves nothing', async function () {
    const gameKey = (id: string): object => ({ system: 'otherLeague', id })
    const first = await schedule('owner', {
      games: [
        {
          ...springRow(),
          opponent: { name: 'Coyotes', externalId: opponentKey('coyotes-a') },
          externalId: gameKey('coyotes-g1')
        }
      ]
    })
    const coyotes = await awayTeamOf(first.body.results[0].gameId)
    await schedule(
      'site',
      { games: [{ ...springRow(), opponent: { name: 'Coyotes' } }] },
      gulls
    )
    const named = {
      name: 'Coyotes Select 12U',
      externalId: opponentKey('coyotes-a')
    }

    // A new game.
    const fresh = {
      ...springRow(),
      opponent: named,
      externalId: gameKey('coyotes-g2')
    }
    const created = await schedule('owner', { games: [fresh] })
    expect(created.body.results[0].result).equals('created')
    const freshId: string = created.body.results[0].gameId
    const [select, ...others] = await teamsNamed('Coyotes Select 12U')
    expect(others).deep.equals([])
    expect(select.kind).equals('external')
    expect(await awayTeamOf(freshId)).equals(select.id)
    const again = await schedule('owner', { games: [fresh] })
    expect(again.body.results[0].result).equals('unchanged')
    expect(await awayTeamOf(freshId)).equals(select.id)

    // A held game on a placeholder.
    const held = await placeholderGame('coyotes-g3', 'Placeholder K')
    const moved = await schedule('owner', {
      games: [{ ...held.row, opponent: named }]
    })
    expect(moved.body.results[0].result).equals('updated')
    expect(await awayTeamOf(held.gameId)).equals(select.id)
    const still = await schedule('owner', {
      games: [{ ...held.row, opponent: named }]
    })
    expect(still.body.results[0].result).equals('unchanged')
    expect(await awayTeamOf(held.gameId)).equals(select.id)

    // The shared team keeps its name and the id.
    expect(await teamsNamed('Coyotes')).deep.equals([
      { id: coyotes, kind: 'external' }
    ])
    expect(await holdersOf('coyotes-a')).deep.equals([
      { entity_type: 'team', entity_id: coyotes }
    ])
  })

  it('gives a placeholder no id, and never renames one that has an id', async function () {
    // A new game against a placeholder: the id is not recorded on it.
    const made = await schedule('owner', {
      games: [
        {
          ...springRow(),
          opponent: { name: 'TBA', externalId: opponentKey('tba-1') }
        }
      ]
    })
    expect(made.body.results[0].result).equals('created')
    expect(await teamsNamed('TBA')).length(1)
    expect(await holdersOf('tba-1')).deep.equals([])

    // A placeholder that holds an id from before.
    const { row, gameId, placeholder } = await placeholderGame(
      'tbd-held-1',
      'TBD- 01/02'
    )
    await db!
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'team',
        entity_id: placeholder,
        system: 'otherLeague',
        kind: 'opponent',
        external_id: 'tbd-held-o1'
      })
      .execute()
    const named = { name: 'Kingsnakes', externalId: opponentKey('tbd-held-o1') }
    const answer = await schedule('owner', {
      games: [{ ...row, opponent: named }]
    })
    expect(answer.body.results[0].result).equals('updated')
    const [kingsnakes] = await teamsNamed('Kingsnakes')
    expect(await awayTeamOf(gameId)).equals(kingsnakes.id)
    expect(await teamsNamed('TBD- 01/02')).deep.equals([
      { id: placeholder, kind: 'external' }
    ])
    const again = await schedule('owner', {
      games: [{ ...row, opponent: named }]
    })
    expect(again.body.results[0].result).equals('unchanged')
  })

  it('moves a game to the team that already has the new name rather than renaming its own', async function () {
    const gameKey = (id: string): object => ({ system: 'otherLeague', id })
    const made = await schedule('owner', {
      games: [
        { ...springRow(), opponent: { name: 'Pythons' } },
        {
          ...springRow(),
          opponent: { name: 'Boas', externalId: opponentKey('boas-1') },
          externalId: gameKey('boas-g1')
        }
      ]
    })
    const pythons = await awayTeamOf(made.body.results[0].gameId)
    const gameId: string = made.body.results[1].gameId
    const boas = await awayTeamOf(gameId)
    const row = {
      ...springRow(),
      opponent: { name: 'pythons', externalId: opponentKey('boas-1') },
      externalId: gameKey('boas-g1')
    }
    const answer = await schedule('owner', { games: [row] })
    expect(answer.body.results[0].result).equals('updated')
    expect(await awayTeamOf(gameId)).equals(pythons)
    expect(await teamsNamed('Boas')).deep.equals([
      { id: boas, kind: 'external' }
    ])
    expect(await teamsNamed('pythons')).deep.equals([])
    const again = await schedule('owner', { games: [row] })
    expect(again.body.results[0].result).equals('unchanged')

    // A new game with the same row lands on the Pythons too, and stays.
    const fresh = {
      ...springRow(),
      opponent: row.opponent,
      externalId: gameKey('boas-g2')
    }
    const created = await schedule('owner', { games: [fresh] })
    expect(created.body.results[0].result).equals('created')
    const freshId: string = created.body.results[0].gameId
    expect(await awayTeamOf(freshId)).equals(pythons)
    const still = await schedule('owner', { games: [fresh] })
    expect(still.body.results[0].result).equals('unchanged')
    expect(await awayTeamOf(freshId)).equals(pythons)
  })

  it('renames an external opponent the row’s id finds, in every game it plays', async function () {
    const vipers = {
      ...springRow(),
      opponent: { name: 'Vipers', externalId: opponentKey('vipers-1') }
    }
    const gameKey = (id: string): object => ({ system: 'otherLeague', id })
    const made = await schedule('owner', {
      games: [
        { ...vipers, externalId: gameKey('rename-1') },
        { ...springRow(), opponent: vipers.opponent }
      ]
    })
    const [renamed, other] = made.body.results.map((r: any) => r.gameId)
    const team = await awayTeamOf(renamed)
    expect(await awayTeamOf(other)).equals(team)

    const answer = await listening(
      async () =>
        await schedule('owner', {
          games: [
            {
              ...vipers,
              opponent: {
                name: 'Vipers Elite',
                externalId: opponentKey('vipers-1')
              },
              externalId: gameKey('rename-1')
            }
          ]
        }),
      2
    )
    // Every screen holding a game against the team hears of its new name.
    expect(
      answer.heard.map(payload => JSON.stringify(payload)).sort()
    ).deep.equals(
      [renamed, other]
        .map(game => JSON.stringify({ game, kind: 'game' }))
        .sort()
    )
    expect(answer.result.body.results[0].result).equals('updated')
    expect(await awayTeamOf(renamed)).equals(team)
    expect(await teamsNamed('Vipers Elite')).deep.equals([
      { id: team, kind: 'external' }
    ])
    const otherGame = await db!
      .selectFrom('games')
      .innerJoin('teams', 'teams.id', 'games.away_team_id')
      .select('teams.name')
      .where('games.id', '=', other)
      .executeTakeFirstOrThrow()
    expect(otherGame.name).equals('Vipers Elite')

    // The same name again is no change.
    const again = await schedule('owner', {
      games: [
        {
          ...vipers,
          opponent: {
            name: 'vipers elite',
            externalId: opponentKey('vipers-1')
          },
          externalId: gameKey('rename-1')
        }
      ]
    })
    expect(again.body.results[0].result).equals('unchanged')
    expect(await teamsNamed('Vipers Elite')).length(1)
  })

  it('keeps the opponent of a game scored in TeamStation, and applies the rest of the row', async function () {
    for (const how of ['record', 'currentPlay', 'scoringOwner'] as const) {
      const { row, gameId, placeholder } = await placeholderGame(
        `scored-${how}`,
        `Scored ${how}`
      )
      if (how === 'record') {
        const play = {
          about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
          result: {
            eventType: 'stolen_base',
            awayScore: null,
            homeScore: null
          },
          teamStation: { version: 1 }
        }
        await sql`insert into events (id, "gameId", "battingTeamId", gumbo)
          values (${makeId('event')}, ${gameId}, ${placeholder}, ${JSON.stringify(play)}::jsonb)`.execute(
          db!
        )
      } else if (how === 'currentPlay') {
        await sql`update games set "currentPlay" = '{}'::jsonb where id = ${gameId}`.execute(
          db!
        )
      } else {
        // A lineup posted from TeamStation's scorer, and no play yet.
        await db!
          .updateTable('games')
          .set({ scoringOwner: 'teamstation' })
          .where('id', '=', gameId)
          .execute()
      }
      // The opponent alone is refused: the same name changes nothing, and
      // a later time still moves the game.
      const same = await schedule('owner', {
        games: [{ ...row, opponent: { name: `Fresh ${how}` } }]
      })
      expect(same.body.results[0], how).deep.equals({
        index: 0,
        result: 'unchanged',
        gameId,
        status: 'scheduled'
      })
      const later = new Date(Date.UTC(2026, 4, 2, 17, minute)).toISOString()
      const moved = await schedule('owner', {
        games: [{ ...row, startAt: later, opponent: { name: `Fresh ${how}` } }]
      })
      expect(moved.body.results[0], how).deep.equals({
        index: 0,
        result: 'updated',
        gameId,
        status: 'scheduled'
      })
      const { start_at: startAt } = await db!
        .selectFrom('games')
        .select('start_at')
        .where('id', '=', gameId)
        .executeTakeFirstOrThrow()
      expect(new Date(startAt).toISOString(), how).equals(later)
      expect(await awayTeamOf(gameId), how).equals(placeholder)
      // No team is made for an opponent the game cannot take.
      expect(await teamsNamed(`Fresh ${how}`), how).deep.equals([])
      const batting = await db!
        .selectFrom('events')
        .select('battingTeamId')
        .where('gameId', '=', gameId)
        .execute()
      expect(
        batting.map(play => play.battingTeamId),
        how
      ).deep.equals(how === 'record' ? [placeholder] : [])
    }
  })

  it('keeps or moves a held game named by its opponent\u2019s id, and records the id that comes with it', async function () {
    const { row, gameId, placeholder } = await placeholderGame(
      'by-id-1',
      'Plovers'
    )
    const [other] = await teamsNamed('Plovers')
    expect(other.id).equals(placeholder)
    const sandpipers = makeId('team')
    await db!
      .insertInto('teams')
      .values({ id: sandpipers, name: 'Sandpipers', kind: 'external' })
      .execute()

    // Its own opponent, by id: nothing changes, and the id is recorded.
    const same = await schedule('owner', {
      games: [
        {
          ...row,
          opponent: { teamId: placeholder, externalId: opponentKey('plv-1') }
        }
      ]
    })
    expect(same.body.results[0]).deep.equals({
      index: 0,
      result: 'unchanged',
      gameId,
      status: 'scheduled'
    })
    expect(await holdersOf('plv-1')).deep.equals([
      { entity_type: 'team', entity_id: placeholder }
    ])

    // Another external team, by id: the game moves to it.
    const moved = await schedule('owner', {
      games: [{ ...row, opponent: { teamId: sandpipers } }]
    })
    expect(moved.body.results[0]).deep.include({ result: 'updated', gameId })
    expect(await awayTeamOf(gameId)).equals(sandpipers)
  })

  it('gives a placeholder opponent no id, named by its id or not', async function () {
    const { row, gameId, placeholder } = await placeholderGame(
      'by-id-tbd',
      'TBD 0f0f0f0f 2026-05-02 18:00'
    )
    await db!
      .updateTable('games')
      .set({ scoringOwner: 'teamstation' })
      .where('id', '=', gameId)
      .execute()
    const answer = await schedule('owner', {
      games: [
        {
          ...row,
          opponent: { teamId: placeholder, externalId: opponentKey('tbd-1') }
        }
      ]
    })
    expect(answer.body.results[0]).deep.include({
      result: 'unchanged',
      gameId
    })
    expect(await holdersOf('tbd-1')).deep.equals([])

    // A game moved onto it by its id leaves the id free too.
    const other = await placeholderGame('by-id-tbd-2', 'Stints')
    const moved = await schedule('owner', {
      games: [
        {
          ...other.row,
          opponent: { teamId: placeholder, externalId: opponentKey('tbd-2') }
        }
      ]
    })
    expect(moved.body.results[0]).deep.include({
      result: 'updated',
      gameId: other.gameId
    })
    expect(await awayTeamOf(other.gameId)).equals(placeholder)
    expect(await holdersOf('tbd-2')).deep.equals([])
  })

  it('records the id of a scored game\u2019s own opponent, and moves it to no other', async function () {
    const { row, gameId, placeholder } = await placeholderGame(
      'by-id-scored',
      'Scored Avocets'
    )
    await db!
      .updateTable('games')
      .set({ scoringOwner: 'teamstation' })
      .where('id', '=', gameId)
      .execute()
    const stilts = makeId('team')
    await db!
      .insertInto('teams')
      .values({ id: stilts, name: 'Stilts', kind: 'external' })
      .execute()

    // Another team by id, with a free id and a new time: the opponent
    // stays, the time moves, and nobody takes the id.
    const later = new Date(Date.UTC(2026, 4, 3, 17, minute)).toISOString()
    const other = await schedule('owner', {
      games: [
        {
          ...row,
          startAt: later,
          opponent: { teamId: stilts, externalId: opponentKey('avo-1') }
        }
      ]
    })
    expect(other.body.results[0]).deep.include({ result: 'updated', gameId })
    expect(await awayTeamOf(gameId)).equals(placeholder)
    expect(await holdersOf('avo-1')).deep.equals([])

    // Its own opponent by id: the id is recorded on it.
    const own = await schedule('owner', {
      games: [
        {
          ...row,
          startAt: later,
          opponent: { teamId: placeholder, externalId: opponentKey('avo-1') }
        }
      ]
    })
    expect(own.body.results[0]).deep.include({ result: 'unchanged', gameId })
    expect(await holdersOf('avo-1')).deep.equals([
      { entity_type: 'team', entity_id: placeholder }
    ])
  })

  it('moves a scheduled game, swaps its sides in the same row, and announces it', async function () {
    const { row, gameId, dunlins } = await sidedGame('repoint-1')
    const listener = new Client({ connectionString: scratchUrl })
    await listener.connect()
    const heard: unknown[] = []
    listener.on('notification', message => {
      if (message.channel === 'game_changes' && message.payload != null) {
        heard.push(JSON.parse(message.payload))
      }
    })
    await listener.query('LISTEN game_changes')
    try {
      const answer = await schedule('owner', {
        games: [{ ...row, side: 'away', opponent: { name: 'Scorpions' } }]
      })
      expect(answer.body.results[0]).deep.include({
        result: 'updated',
        gameId,
        status: 'scheduled'
      })
      const [scorpions] = await teamsNamed('Scorpions')
      expect(await sidesOf(gameId)).deep.include({
        home_team_id: scorpions.id,
        away_team_id: hawks
      })
      expect(await gamesOf(dunlins)).not.includes(gameId)
      for (let tries = 0; tries < 50 && heard.length < 3; tries++) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      await new Promise(resolve => setTimeout(resolve, 50))
      // The plays are read again: their credits name the new team.
      expect(heard).deep.equals([
        { game: gameId, kind: 'game' },
        { game: gameId, kind: 'lineups' },
        { game: gameId, kind: 'playEdits', generation: 0 }
      ])
    } finally {
      await listener.end()
    }
  })

  it('keeps an opponent whose name the row writes in another case or spacing, even when another team has it', async function () {
    const { row, gameId, placeholder } = await placeholderGame(
      'same-1',
      'Placeholder Q'
    )
    // A second external team of that name, which a search might come to.
    await db!
      .insertInto('teams')
      .values({ id: makeId('team'), name: 'PLACEHOLDER Q', kind: 'external' })
      .execute()
    for (const name of ['placeholder q', '  Placeholder   Q ']) {
      const answer = await schedule('owner', {
        games: [{ ...row, opponent: { name } }]
      })
      expect(answer.body.results[0].result, name).equals('unchanged')
      expect(await awayTeamOf(gameId), name).equals(placeholder)
    }
  })

  it('moves a held game for a name written any looser way, onto a team of that exact name', async function () {
    const { row, gameId, placeholder } = await placeholderGame(
      'loose-1',
      'Otters 1'
    )
    // Case and spacing only: the same opponent.
    const same = await schedule('owner', {
      games: [{ ...row, opponent: { name: ' otters  1 ' } }]
    })
    expect(same.body.results[0].result).equals('unchanged')
    expect(await awayTeamOf(gameId)).equals(placeholder)
    // A number, punctuation or a note is another name: a new team.
    for (const name of ['Otters 2', 'Otters-1', 'Otters 1 (livestream)']) {
      const moved = await schedule('owner', {
        games: [{ ...row, opponent: { name } }]
      })
      expect(moved.body.results[0].result, name).equals('updated')
      const [made, ...more] = await teamsNamed(name)
      expect(more, name).deep.equals([])
      expect(made.kind, name).equals('external')
      expect(await awayTeamOf(gameId), name).equals(made.id)
    }
  })

  async function setField(
    person: Person | null,
    body: unknown,
    gameId = fieldGame
  ): Promise<{ status: number; body: any }> {
    const response = await fetch(`${base}/games/${gameId}/field`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        ...(person == null ? {} : { authorization: `Bearer ${token(person)}` })
      },
      body: JSON.stringify(body)
    })
    return { status: response.status, body: await response.json() }
  }
  const storedFence = async (): Promise<number | null> =>
    (
      await db!
        .selectFrom('games')
        .select(['fence_distance_ft'])
        .where('id', '=', fieldGame)
        .executeTakeFirstOrThrow()
    ).fence_distance_ft

  it('sets and clears a game’s fence for each kind of admin, and audits it', async function () {
    for (const [index, person] of (
      [
        'site',
        'owner',
        'manager',
        'teamRole',
        'divisionAdmin',
        'leagueAdmin'
      ] as const
    ).entries()) {
      const feet = 180 + index
      const answer = await setField(person, { fenceDistanceFt: feet })
      expect(answer.status, person).equals(200)
      expect(answer.body).deep.equals({
        gameId: fieldGame,
        fenceDistanceFt: feet,
        resolvedFenceDistanceFt: feet
      })
      expect(await storedFence()).equals(feet)
    }
    // Null hands the fence back to the division, then the league, then 200.
    await db!
      .updateTable('leagues')
      .set({ fence_distance_ft: 225 })
      .where('id', '=', league)
      .execute()
    const cleared = await setField('divisionAdmin', { fenceDistanceFt: null })
    expect(cleared.body).deep.equals({
      gameId: fieldGame,
      fenceDistanceFt: null,
      resolvedFenceDistanceFt: 225
    })
    expect(await storedFence()).equals(null)

    let audited: Array<{ before: unknown; after: unknown }> = []
    for (let tries = 0; tries < 50 && audited.length < 7; tries++) {
      await new Promise(resolve => setTimeout(resolve, 10))
      audited = await db!
        .selectFrom('audit_log')
        .select(['before', 'after'])
        .where('entity_type', '=', 'game')
        .where('entity_id', '=', fieldGame)
        .orderBy('at')
        .execute()
    }
    expect(audited).length(7)
    expect(audited.at(-1)).deep.equals({
      before: { fenceDistanceFt: 185 },
      after: { fenceDistanceFt: null }
    })
  })

  it('refuses a game’s fence to anybody who does not run the game', async function () {
    await db!
      .deleteFrom('scope_roles')
      .where('user_id', '=', userIdOfGumbo(userOf('otherDivisionAdmin')))
      .where('scope_type', '=', 'team')
      .where('scope_id', '=', hawks)
      .execute()
    expect((await setField(null, { fenceDistanceFt: 200 })).status).equals(401)
    expect(
      (await setField('site', { fenceDistanceFt: 200 }, makeId('game'))).status
    ).equals(404)
    // Another division's admin sees the Hawks' games there, not this one.
    for (const person of ['stranger', 'otherDivisionAdmin'] as const)
      expect(
        (await setField(person, { fenceDistanceFt: 200 })).status,
        person
      ).equals(404)
    for (const person of ['member', 'parent'] as const) {
      const answer = await setField(person, { fenceDistanceFt: 200 })
      expect(answer.status, person).equals(403)
      expect(answer.body.code, person).equals('forbidden')
    }
    for (const body of [
      {},
      { fenceDistanceFt: 0 },
      { fenceDistanceFt: 601 },
      { fenceDistanceFt: 200.5 },
      { fenceDistanceFt: '200' },
      [200]
    ]) {
      expect(
        (await setField('owner', body)).status,
        JSON.stringify(body)
      ).equals(400)
    }
    expect(await storedFence()).equals(null)
  })

  it('rechecks field authority after waiting for a parent-role change to commit', async function () {
    const connection = new Client({ connectionString: scratchUrl })
    await connection.connect()
    const before = await storedFence()
    try {
      await connection.query('begin')
      await connection.query(
        "select pg_advisory_xact_lock(hashtextextended('creation:parent-graph', 0))"
      )
      const pending = setField('divisionAdmin', { fenceDistanceFt: 190 })
      let queued = false
      for (let attempt = 0; attempt < 100 && !queued; attempt++) {
        const blocked = await connection.query<{ n: string }>(
          "select count(*) as n from pg_stat_activity where datname = current_database() and wait_event = 'advisory' and pid <> pg_backend_pid()"
        )
        queued = Number(blocked.rows[0].n) > 0
        if (!queued) await new Promise(resolve => setTimeout(resolve, 10))
      }
      expect(queued).equals(true)
      await connection.query(
        'delete from scope_roles where user_id = $1 and scope_type = $2 and scope_id = $3',
        [userIdOfGumbo(userOf('divisionAdmin')), 'division', spring]
      )
      await connection.query('commit')
      expect((await pending).status).equals(403)
      expect(await storedFence()).equals(before)
    } finally {
      await connection.query('rollback')
      await connection.end()
      await db!
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(userOf('divisionAdmin')),
          scope_type: 'division',
          scope_id: spring,
          role: 'admin'
        })
        .onConflict(oc =>
          oc.columns(['user_id', 'scope_type', 'scope_id', 'role']).doNothing()
        )
        .execute()
    }
  })
  it('refuses a game’s fence once the game has plays, whatever its status', async function () {
    const setStatus = async (
      status: 'scheduled' | 'inProgress' | 'final' | 'cancelled'
    ): Promise<void> => {
      await db!
        .updateTable('games')
        .set({ status })
        .where('id', '=', fieldGame)
        .execute()
    }
    // Under way with nothing posted yet, its fence can still move.
    await setStatus('inProgress')
    expect((await setField('site', { fenceDistanceFt: null })).status).equals(
      200
    )
    const play = {
      about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
      result: { eventType: 'stolen_base', awayScore: null, homeScore: null }
    }
    await sql`insert into events (id, "gameId", "battingTeamId", gumbo)
      values (${makeId('event')}, ${fieldGame}, ${hawks}, ${JSON.stringify(play)}::jsonb)`.execute(
      db!
    )
    for (const status of [
      'scheduled',
      'inProgress',
      'final',
      'cancelled'
    ] as const) {
      await setStatus(status)
      const answer = await setField('site', { fenceDistanceFt: 250 })
      expect(answer.status, status).equals(409)
      expect(answer.body.code, status).equals('conflict')
      expect(answer.body.message, status).equals(
        'The fence is fixed once a game has plays'
      )
      expect(await storedFence(), status).equals(null)
    }
    // Who may not set it at all still hears so first.
    expect((await setField('member', { fenceDistanceFt: 250 })).status).equals(
      403
    )
    await db!.deleteFrom('events').where('gameId', '=', fieldGame).execute()
    await setStatus('scheduled')

    // A first post that holds the game while the fence is set wins: the
    // fence is refused once it commits.
    let answer: Promise<{ status: number }> | undefined
    await db!.transaction().execute(async trx => {
      await trx
        .selectFrom('games')
        .select('id')
        .where('id', '=', fieldGame)
        .forUpdate()
        .execute()
      await sql`insert into events (id, "gameId", "battingTeamId", gumbo)
        values (${makeId('event')}, ${fieldGame}, ${hawks}, ${JSON.stringify(play)}::jsonb)`.execute(
        trx
      )
      answer = setField('site', { fenceDistanceFt: 250 })
      await new Promise(resolve => setTimeout(resolve, 200))
    })
    expect((await answer!).status).equals(409)
    expect(await storedFence()).equals(null)
    await db!.deleteFrom('events').where('gameId', '=', fieldGame).execute()
    expect((await setField('site', { fenceDistanceFt: null })).status).equals(
      200
    )
  })

  describe('Counts in', function () {
    // Season Z holds S1, S2 and S3, season Y holds Y1, and N has no league.
    // S1 and S2 keep timezones of their own, so a defaulted game's says
    // which division filed it.
    const leagueZ = makeId('league')
    const seasonZ = makeId('season')
    const seasonY = makeId('season')
    const s1 = makeId('division')
    const s2 = makeId('division')
    const s3 = makeId('division')
    const y1 = makeId('division')
    const n = makeId('division')
    const teamA = makeId('team')
    const teamB = makeId('team')
    const teamC = makeId('team')
    const teamE = makeId('team')
    const teamM = makeId('team')
    const teamX = makeId('team')
    const tokens = new Map<string, string>()
    const as = (who: string): string =>
      who === 'site' || who === 'stranger'
        ? token(who)
        : (tokens.get(who) ?? `tok_counts_${who}_unknown000000`)
    let starts = 0
    const nextStart = (): string => {
      starts += 1
      return new Date(
        Date.UTC(2027, 3, 1 + (starts % 28), 12, starts)
      ).toISOString()
    }

    before(async function () {
      if (db == null) this.skip()
      const now = new Date()
      const people = [
        'leagueAdmin',
        's1Admin',
        's2Admin',
        'bAdmin',
        's1AndB',
        's1AndS3',
        'bMember',
        'machine'
      ]
      const ids = new Map<string, number>()
      for (const person of people) {
        const made = mintUserId(id =>
          [...users.values(), ...ids.values()].includes(id)
        )
        ids.set(person, made.userId)
        await insertFixtureUsers(db, {
          id: userIdOfGumbo(made.userId),
          legacyId: made.legacyId,
          display_name: `counts ${person}`,
          is_admin: false,
          login_enabled: true,
          created_at: now,
          updated_at: now
        })
        const value = `tok_counts_${person}_0000000000`
        tokens.set(person, value)
        await db
          .insertInto('auth_sessions')
          .values({
            id: makeId('authSession'),
            user_id: userIdOfGumbo(made.userId),
            token_hash: hashToken(value),
            created_at: now,
            expires_at: new Date(now.getTime() + 3_600_000)
          })
          .execute()
      }
      const user = (person: string): string => userIdOfGumbo(ids.get(person)!)
      // The league admin's machine token: it manages no organization.
      await db
        .insertInto('api_tokens')
        .values({
          id: makeId('apiToken'),
          user_id: user('leagueAdmin'),
          label: 'Demo importer',
          token_hash: hashToken('tok_counts_api_0000000000'),
          created_at: now,
          expires_at: null
        })
        .execute()
      tokens.set('api', 'tok_counts_api_0000000000')
      await db
        .insertInto('scope_roles')
        .values(
          (
            [
              ['leagueAdmin', 'league', leagueZ],
              ['s1Admin', 'division', s1],
              ['s2Admin', 'division', s2],
              ['bAdmin', 'team', teamB],
              ['s1AndB', 'division', s1],
              ['s1AndB', 'team', teamB],
              ['s1AndS3', 'division', s1],
              ['s1AndS3', 'division', s3]
            ] as const
          ).map(([person, scopeType, scopeId]) => ({
            id: makeId('scopeRole'),
            user_id: user(person),
            scope_type: scopeType,
            scope_id: scopeId
          }))
        )
        .execute()

      await db
        .insertInto('leagues')
        .values({ id: leagueZ, name: 'Demo League Z' })
        .execute()
      await db
        .insertInto('seasons')
        .values([
          {
            id: seasonZ,
            league_id: leagueZ,
            name: 'Demo Z',
            starts_on: '2027-03-01',
            ends_on: '2027-06-30',
            timezone: 'UTC'
          },
          {
            id: seasonY,
            league_id: leagueZ,
            name: 'Demo Y',
            starts_on: '2027-07-01',
            ends_on: '2027-10-31',
            timezone: 'UTC'
          }
        ])
        .execute()
      // Its own dates and timezone: the season's trigger leaves them alone.
      const dated = (id: string, name: string, timezone: string): object => ({
        id,
        name,
        year: 2027,
        starts_on: '2027-03-01',
        ends_on: '2027-06-30',
        timezone,
        dates_overridden: true
      })
      await db
        .insertInto('divisions')
        .values([
          {
            ...dated(s1, 'Demo S1', 'America/Los_Angeles'),
            league_id: leagueZ,
            season_id: seasonZ
          },
          {
            ...dated(s2, 'Demo S2', 'America/New_York'),
            league_id: leagueZ,
            season_id: seasonZ
          },
          {
            ...dated(s3, 'Demo S3', 'America/Chicago'),
            league_id: leagueZ,
            season_id: seasonZ
          },
          {
            ...dated(y1, 'Demo Y1', 'UTC'),
            league_id: leagueZ,
            season_id: seasonY
          },
          dated(n, 'Demo N', 'UTC')
        ] as never)
        .execute()
      await db
        .insertInto('teams')
        .values([
          { id: teamA, name: 'Demo A', league_id: leagueZ },
          { id: teamB, name: 'Demo B', league_id: leagueZ },
          { id: teamC, name: 'Demo C', league_id: leagueZ },
          { id: teamE, name: 'Demo E', league_id: leagueZ },
          { id: teamM, name: 'Demo M' },
          {
            id: teamX,
            name: 'Demo X',
            kind: 'external',
            custodian_type: 'division',
            custodian_id: s1
          }
        ])
        .execute()
      const plays = [
        [s1, teamA],
        [s2, teamB],
        [s3, teamC],
        [y1, teamE],
        [n, teamM]
      ] as const
      await db
        .insertInto('division_teams')
        .values(
          plays.map(([division, team]) => ({
            division_id: division,
            team_id: team
          }))
        )
        .execute()
      await db
        .insertInto('division_team_parents')
        .values(
          plays.map(([division, team]) => ({
            division_id: division,
            team_id: team
          }))
        )
        .execute()
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: user('bMember'),
          team_id: teamB,
          role: 'member'
        })
        .execute()
    })

    /** A game of B at home to A, filed in S2, unless told otherwise. */
    async function newGame(
      fields: Record<string, unknown> = {}
    ): Promise<string> {
      const id = makeId('game')
      await db!
        .insertInto('games')
        .values({
          id,
          home_team_id: teamB,
          away_team_id: teamA,
          division_id: s2,
          start_at: new Date(nextStart()),
          ...fields
        })
        .execute()
      return id
    }
    const client = (who: string): TeamStationClient =>
      new TeamStationClient({ baseUrl: base, token: as(who) })
    async function call(
      who: string | null,
      method: 'GET' | 'PUT' | 'POST',
      path: string,
      body?: unknown
    ): Promise<{ status: number; body: any }> {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(who == null ? {} : { authorization: `Bearer ${as(who)}` })
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
      return { status: response.status, body: await response.json() }
    }
    const move = async (
      who: string | null,
      gameId: string,
      body: unknown
    ): Promise<{ status: number; body: any }> =>
      await call(who, 'PUT', `/games/${gameId}/division`, body)
    const stored = async (
      gameId: string
    ): Promise<{ division_id: string | null; updated_at: Date }> =>
      await db!
        .selectFrom('games')
        .select(['division_id', 'updated_at'])
        .where('id', '=', gameId)
        .executeTakeFirstOrThrow()
    /** Each option, with whether the caller may move the game there. */
    const options = {
      s2ForB: (canMove: boolean) => ({
        divisionId: s2,
        name: 'Demo S2',
        teamId: teamB,
        canMove
      }),
      s1ForA: (canMove: boolean) => ({
        divisionId: s1,
        name: 'Demo S1',
        teamId: teamA,
        canMove
      })
    }
    /** The audit rows of a game, once the first of them is written. */
    const audits = async (
      gameId: string
    ): Promise<Array<{ before: unknown; after: unknown }>> => {
      let audited: Array<{ before: unknown; after: unknown }> = []
      for (let tries = 0; tries < 50 && audited.length === 0; tries++) {
        await new Promise(resolve => setTimeout(resolve, 10))
        audited = await db!
          .selectFrom('audit_log')
          .select(['before', 'after'])
          .where('entity_type', '=', 'game')
          .where('entity_id', '=', gameId)
          .execute()
      }
      return audited
    }

    it('answers where a crossover counts for each team, and refuses to move it', async function () {
      for (const countsInBoth of [true, false]) {
        const gameId = await newGame()
        const crossover = {
          division_id: s2,
          cross_division_id: s1,
          counts_in_both: countsInBoth
        }
        await db!
          .updateTable('games')
          .set(crossover)
          .where('id', '=', gameId)
          .execute()
        const answer = await client('leagueAdmin').gameDivision(gameId)
        expect(answer.canMove).equals(false)
        expect(answer.options).deep.equals([
          options.s2ForB(false),
          countsInBoth
            ? options.s1ForA(false)
            : { ...options.s2ForB(false), teamId: teamA }
        ])
        const refused = await move('leagueAdmin', gameId, { divisionId: s1 })
        expect(refused.status).equals(409)
        expect(JSON.stringify(refused.body)).includes(
          'This game was scheduled across divisions by the Auto-Scheduler. Clear it there to change where it counts.'
        )
        expect(
          await db!
            .selectFrom('games')
            .select(['division_id', 'cross_division_id', 'counts_in_both'])
            .where('id', '=', gameId)
            .executeTakeFirstOrThrow()
        ).deep.equals(crossover)
      }
    })

    it('answers where a game counts, where it could, and who may move it', async function () {
      const gameId = await newGame()
      expect(await client('leagueAdmin').gameDivision(gameId)).deep.equals({
        divisionId: s2,
        options: [options.s2ForB(false), options.s1ForA(true)],
        canMove: true,
        movable: true
      })
      expect(await client('bMember').gameDivision(gameId)).deep.equals({
        divisionId: s2,
        options: [options.s2ForB(false), options.s1ForA(false)],
        canMove: false,
        movable: true
      })
      // A machine token manages no organization: it reads, and moves nothing.
      expect(
        (await call('api', 'GET', `/games/${gameId}/division`)).body
      ).deep.include({ canMove: false, movable: true })
      expect((await move('api', gameId, { divisionId: s1 })).status).equals(403)
      expect(
        (await call('stranger', 'GET', `/games/${gameId}/division`)).status
      ).equals(404)
      expect(
        (await call('site', 'GET', `/games/${makeId('game')}/division`)).status
      ).equals(404)
      expect(
        (await call(null, 'GET', `/games/${gameId}/division`)).status
      ).equals(401)

      const open = await newGame({ home_team_id: teamM, division_id: n })
      expect(await client('site').gameDivision(open)).deep.equals({
        divisionId: n,
        options: [
          { divisionId: n, name: 'Demo N', teamId: teamM, canMove: false }
        ],
        canMove: false,
        movable: true
      })
      const outside = await newGame({ division_id: null })
      expect(await client('site').gameDivision(outside)).deep.equals({
        divisionId: null,
        options: [],
        canMove: false,
        movable: true
      })
    })

    it('moves a game to its away team’s division, tells both divisions, reloads it, rebuilds its stats and audits it', async function () {
      const gameId = await newGame()
      const notices = await listenScreenScopes(db!)
      const listener = new Client({ connectionString: scratchUrl })
      await listener.connect()
      const heard: unknown[] = []
      listener.on('notification', message => {
        if (message.channel === 'game_changes' && message.payload != null)
          heard.push(JSON.parse(message.payload))
      })
      await listener.query('LISTEN game_changes')
      try {
        const mark = notices.mark()
        const answer = await client('leagueAdmin').moveGameDivision(gameId, s1)
        expect(answer).deep.equals({
          divisionId: s1,
          options: [options.s2ForB(true), options.s1ForA(false)],
          canMove: true,
          movable: true
        })
        expect((await stored(gameId)).division_id).equals(s1)
        for (const ids of [
          { divisionId: s2 },
          { divisionId: s1 },
          { teamId: teamA },
          { teamId: teamB },
          { gameId }
        ])
          await notices.named(mark, ids)
        for (let tries = 0; tries < 50 && heard.length === 0; tries++)
          await new Promise(resolve => setTimeout(resolve, 10))
        expect(heard).deep.equals([{ game: gameId, kind: 'game' }])
      } finally {
        await listener.end()
        await notices.close()
      }
      const stats = await db!
        .selectFrom('game_stats_state')
        .select('status')
        .where('game_id', '=', gameId)
        .executeTakeFirstOrThrow()
      expect(stats.status).equals('pending')
      expect(await audits(gameId)).deep.equals([
        { before: { divisionId: s2 }, after: { divisionId: s1 } }
      ])
    })

    it('closes the game’s pending proposals when it moves, and no other game’s', async function () {
      const gameId = await newGame()
      const otherGame = await newGame()
      const { id: sender } = await db!
        .selectFrom('users')
        .select('id')
        .executeTakeFirstOrThrow()
      const proposal = (id: string, game: string): object => ({
        id,
        kind: 'game',
        sender_id: sender,
        sender_scope_type: 'team',
        sender_scope_id: teamA,
        terms: JSON.stringify({
          gameId: game,
          game: { homeTeamId: teamA, awayTeamId: teamB }
        }),
        sent_at: new Date(),
        expires_at: new Date(Date.now() + 86_400_000),
        game_id: game,
        initiating_team_id: teamA
      })
      const moved = makeId('invite')
      const kept = makeId('invite')
      await db!
        .insertInto('group_requests')
        .values([proposal(moved, gameId), proposal(kept, otherGame)] as never)
        .execute()
      try {
        expect(
          (await move('leagueAdmin', gameId, { divisionId: s1 })).status
        ).equals(200)
        const states = await db!
          .selectFrom('group_requests')
          .select(['id', 'status', 'resolved_at', 'resolved_by'])
          .where('id', 'in', [moved, kept])
          .execute()
        const of = (id: string): (typeof states)[number] =>
          states.find(row => row.id === id)!
        expect(of(moved).status).equals('superseded')
        expect(of(moved).resolved_at).not.equals(null)
        expect(of(moved).resolved_by).not.equals(null)
        expect(of(kept)).deep.include({
          status: 'pending',
          resolved_at: null,
          resolved_by: null
        })
      } finally {
        await db!
          .deleteFrom('group_requests')
          .where('id', 'in', [moved, kept])
          .execute()
      }
    })

    it('files a published game under its new division on the rescheduling list, and no other game', async function () {
      const gameId = await newGame()
      const otherGame = await newGame()
      const { id: admin } = await db!
        .selectFrom('users')
        .select('id')
        .where('display_name', '=', 'counts leagueAdmin')
        .executeTakeFirstOrThrow()
      const previewId = makeId('schedulePreview')
      await db!
        .insertInto('schedule_previews')
        .values({
          id: previewId,
          league_id: leagueZ,
          created_by: admin,
          mode: 'full',
          input: '{}',
          status: 'published',
          published_at: new Date()
        })
        .execute()
      await db!
        .insertInto('schedule_preview_games')
        .values(
          [gameId, otherGame].map((game, index) => ({
            preview_id: previewId,
            game_key: `counts-${index}`,
            division_id: s2,
            home_team_id: teamB,
            away_team_id: teamA,
            game_id: game
          }))
        )
        .execute()
      const listed = async (): Promise<Record<string, string>> =>
        Object.fromEntries(
          (
            await db!
              .selectFrom('schedule_preview_games')
              .select(['game_id', 'division_id'])
              .where('preview_id', '=', previewId)
              .execute()
          ).map(row => [row.game_id, row.division_id])
        )
      try {
        expect(
          (await move('leagueAdmin', gameId, { divisionId: s1 })).status
        ).equals(200)
        expect(await listed()).deep.equals({
          [gameId]: s1,
          [otherGame]: s2
        })
      } finally {
        await db!
          .deleteFrom('schedule_preview_games')
          .where('preview_id', '=', previewId)
          .execute()
        await db!
          .updateTable('games')
          .set({ schedule_preview_id: null })
          .where('schedule_preview_id', '=', previewId)
          .execute()
        await db!
          .deleteFrom('schedule_previews')
          .where('id', '=', previewId)
          .execute()
      }
    })

    it('changes nothing for the division the game counts in already', async function () {
      const gameId = await newGame()
      const before = await stored(gameId)
      const notices = await listenScreenScopes(db!)
      try {
        const mark = notices.mark()
        const answer = await move('leagueAdmin', gameId, { divisionId: s2 })
        expect(answer.status).equals(200)
        expect(answer.body).deep.include({ divisionId: s2, canMove: true })
        expect(await stored(gameId)).deep.equals(before)
        const heard = await notices.since(mark)
        expect(
          heard.filter(
            notice =>
              notice.gameId === gameId ||
              notice.divisionId === s1 ||
              notice.divisionId === s2
          )
        ).deep.equals([])
      } finally {
        await notices.close()
      }
    })

    it('refuses a division neither team plays in for the game, and a body naming none', async function () {
      const gameId = await newGame()
      for (const [divisionId, message] of [
        [s3, 'Demo S3 is neither team’s division for this game'],
        [y1, 'Demo Y1 is neither team’s division for this game'],
        [makeId('division'), 'Choose the home or the away team’s division']
      ]) {
        const answer = await move('leagueAdmin', gameId, { divisionId })
        expect(answer.status, divisionId).equals(400)
        expect(answer.body.message, divisionId).equals(message)
      }
      for (const body of [{}, { divisionId: '' }, { divisionId: 7 }])
        expect(
          (await move('leagueAdmin', gameId, body)).status,
          JSON.stringify(body)
        ).equals(400)
      expect((await stored(gameId)).division_id).equals(s2)

      // A division the caller cannot see is not named to them.
      const unseen = await move('s1Admin', gameId, { divisionId: s3 })
      expect(unseen.status).equals(400)
      expect(unseen.body.message).equals(
        'Choose the home or the away team’s division'
      )

      // A league-less division is the only one its game may count in.
      const open = await newGame({ home_team_id: teamM, division_id: n })
      const kept = await move('site', open, { divisionId: n })
      expect(kept.status).equals(200)
      expect(kept.body.divisionId).equals(n)
      expect((await move('site', open, { divisionId: s1 })).status).equals(400)
      expect((await stored(open)).division_id).equals(n)
    })

    it('moves a game only before its first pitch, and never a withdrawn one', async function () {
      const play = {
        about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
        result: { eventType: 'stolen_base', awayScore: null, homeScore: null }
      }
      const withPlay = await newGame()
      await sql`insert into events (id, "gameId", "battingTeamId", gumbo)
        values (${makeId('event')}, ${withPlay}, ${teamA}, ${JSON.stringify(play)}::jsonb)`.execute(
        db!
      )
      const cases = [
        [
          withPlay,
          'A game can move to another division only before the first pitch'
        ],
        [
          await newGame({ status: 'inProgress' }),
          'A game can move to another division only before the first pitch'
        ],
        [
          await newGame({ status: 'final' }),
          'A game can move to another division only before the first pitch'
        ],
        [
          await newGame({
            currentPlay: JSON.stringify({
              about: { atBatIndex: 0, inning: 1, halfInning: 'top' }
            })
          }),
          'A game can move to another division only before the first pitch'
        ],
        [
          await newGame({
            status: 'cancelled',
            cancellation_reason: 'withdrawal',
            withdrawn_by_team_id: teamA,
            withdrawn_at: new Date()
          }),
          'This canceled game cannot be changed.'
        ]
      ] as const
      for (const [gameId, message] of cases) {
        const answer = await move('leagueAdmin', gameId, { divisionId: s1 })
        expect(answer.status, message).equals(409)
        expect(answer.body.message).equals(message)
        expect((await stored(gameId)).division_id).equals(s2)
        expect(await client('leagueAdmin').gameDivision(gameId)).deep.include({
          divisionId: s2,
          canMove: true,
          movable: false
        })
      }
    })

    it('moves a game for whoever schedules one of its teams and administers the division it goes to', async function () {
      const gameId = await newGame()
      const member = await move('bMember', gameId, { divisionId: s1 })
      expect(member.status).equals(403)
      expect(member.body.message).equals(
        'Only an admin of its teams, its division or its league may move a game to another division'
      )
      expect(
        (await move('stranger', gameId, { divisionId: s1 })).status
      ).equals(404)
      for (const person of ['bAdmin', 's2Admin']) {
        const answer = await move(person, gameId, { divisionId: s1 })
        expect(answer.status, person).equals(403)
        expect(answer.body.message, person).equals(
          'Only an administrator of Demo S1 may move a game into it'
        )
        expect(
          (await client(person).gameDivision(gameId)).canMove,
          person
        ).equals(false)
      }
      expect((await move(null, gameId, { divisionId: s1 })).status).equals(401)
      expect((await stored(gameId)).division_id).equals(s2)

      expect((await client('s1Admin').gameDivision(gameId)).canMove).equals(
        true
      )
      expect((await move('s1Admin', gameId, { divisionId: s1 })).status).equals(
        200
      )
      expect((await stored(gameId)).division_id).equals(s1)
      const other = await newGame()
      expect((await move('site', other, { divisionId: s1 })).status).equals(200)
      expect((await stored(other)).division_id).equals(s1)
    })

    it('audits two moves of a game to the same division once', async function () {
      const gameId = await newGame()
      const answers = await Promise.all([
        move('leagueAdmin', gameId, { divisionId: s1 }),
        move('leagueAdmin', gameId, { divisionId: s1 })
      ])
      expect(answers.map(answer => answer.status)).deep.equals([200, 200])
      expect((await stored(gameId)).division_id).equals(s1)
      expect(await audits(gameId)).length(1)
      await new Promise(resolve => setTimeout(resolve, 200))
      expect(await audits(gameId)).deep.equals([
        { before: { divisionId: s2 }, after: { divisionId: s1 } }
      ])
    })

    it('moves a game out of a third division it is hosted in only for that division’s administrator', async function () {
      const gameId = await newGame({ division_id: s3 })
      // S1's admin schedules A, and may not take the game from S3.
      expect(await client('s1Admin').gameDivision(gameId)).deep.equals({
        divisionId: s3,
        options: [options.s2ForB(false), options.s1ForA(false)],
        canMove: false,
        movable: true
      })
      const refused = await move('s1Admin', gameId, { divisionId: s1 })
      expect(refused.status).equals(403)
      expect(refused.body.message).equals(
        'Only an administrator of Demo S3 may move a game out of it'
      )
      expect((await stored(gameId)).division_id).equals(s3)

      // S3's and S1's admin may move it to S1 only, and each option says so.
      expect(await client('s1AndS3').gameDivision(gameId)).deep.equals({
        divisionId: s3,
        options: [options.s2ForB(false), options.s1ForA(true)],
        canMove: true,
        movable: true
      })
      const intoS2 = await move('s1AndS3', gameId, { divisionId: s2 })
      expect(intoS2.status).equals(403)
      expect(intoS2.body.message).equals(
        'Only an administrator of Demo S2 may move a game into it'
      )
      expect((await stored(gameId)).division_id).equals(s3)
      expect((await move('s1AndS3', gameId, { divisionId: s1 })).status).equals(
        200
      )
      expect((await stored(gameId)).division_id).equals(s1)

      const other = await newGame({ division_id: s3 })
      expect(await client('leagueAdmin').gameDivision(other)).deep.include({
        options: [options.s2ForB(true), options.s1ForA(true)],
        canMove: true
      })
      expect(
        (await move('leagueAdmin', other, { divisionId: s2 })).status
      ).equals(200)
      expect((await stored(other)).division_id).equals(s2)
    })

    it('files a new away game in the home team’s division of the season when the caller administers it', async function () {
      const post = async (
        who: string,
        row: Record<string, unknown>
      ): Promise<{ result: string; gameId: string; error?: unknown }> => {
        const answer = await call(who, 'POST', `/teams/${teamA}/games`, {
          games: [{ startAt: nextStart(), ...row }]
        })
        expect(answer.status).equals(200)
        return answer.body.results[0]
      }
      const filed = async (
        gameId: string
      ): Promise<{ division_id: string | null; timezone: string }> =>
        await db!
          .selectFrom('games')
          .select(['division_id', 'timezone'])
          .where('id', '=', gameId)
          .executeTakeFirstOrThrow()

      const atB = await post('leagueAdmin', {
        opponent: { teamId: teamB },
        side: 'away'
      })
      expect(atB.result).equals('created')
      expect(await filed(atB.gameId)).deep.equals({
        division_id: s2,
        timezone: 'America/New_York'
      })
      for (const opponent of [teamX, teamE]) {
        const row = await post('leagueAdmin', {
          opponent: { teamId: opponent },
          side: 'away'
        })
        expect(row.result, opponent).equals('created')
        expect((await filed(row.gameId)).division_id, opponent).equals(s1)
      }
      const unadministered = await post('s1AndB', {
        opponent: { teamId: teamB },
        side: 'away'
      })
      expect(unadministered.result).equals('created')
      expect((await filed(unadministered.gameId)).division_id).equals(s1)
      const home = await post('leagueAdmin', {
        opponent: { teamId: teamB },
        side: 'home'
      })
      expect(await filed(home.gameId)).deep.equals({
        division_id: s1,
        timezone: 'America/Los_Angeles'
      })
    })

    it('lands an away row’s id on the home team’s twin in the division it files the game in', async function () {
      const count = async (): Promise<number> =>
        Number(
          (
            await db!
              .selectFrom('games')
              .select(eb => eb.fn.countAll().as('count'))
              .executeTakeFirstOrThrow()
          ).count
        )
      const holder = async (id: string): Promise<string | undefined> =>
        (
          await db!
            .selectFrom('external_ids')
            .select('entity_id')
            .where('system', '=', 'otherLeague')
            .where('external_id', '=', id)
            .executeTakeFirst()
        )?.entity_id

      const twin = await newGame()
      const { start_at: start } = await db!
        .selectFrom('games')
        .select('start_at')
        .where('id', '=', twin)
        .executeTakeFirstOrThrow()
      const before = await count()
      const landed = await call(
        'leagueAdmin',
        'POST',
        `/teams/${teamA}/games`,
        {
          games: [
            {
              opponent: { teamId: teamB },
              side: 'away',
              startAt: start.toISOString(),
              externalId: { system: 'otherLeague', id: 'counts-twin-1' }
            }
          ]
        }
      )
      expect(landed.body.results[0]).deep.include({
        result: 'updated',
        gameId: twin
      })
      expect(await count()).equals(before)
      expect((await stored(twin)).division_id).equals(s2)
      expect(await holder('counts-twin-1')).equals(twin)

      // Filed in S1 by a caller who does not administer S2, it still finds
      // the game in S2 and matches it, unchanged, keeping no id of its own.
      const other = await newGame()
      const { start_at: otherStart } = await db!
        .selectFrom('games')
        .select('start_at')
        .where('id', '=', other)
        .executeTakeFirstOrThrow()
      const between = await count()
      const matched = await call('s1AndB', 'POST', `/teams/${teamA}/games`, {
        games: [
          {
            opponent: { teamId: teamB },
            side: 'away',
            startAt: otherStart.toISOString(),
            externalId: { system: 'otherLeague', id: 'counts-twin-2' }
          }
        ]
      })
      expect(matched.body.results[0]).deep.include({
        result: 'unchanged',
        gameId: other
      })
      expect(await count()).equals(between)
      expect((await stored(other)).division_id).equals(s2)
      expect(await holder('counts-twin-2')).equals(undefined)
    })

    it('lands an away row’s id on its twin that Counts in moved into the row’s own division', async function () {
      const twin = await newGame()
      const { start_at: start } = await db!
        .selectFrom('games')
        .select('start_at')
        .where('id', '=', twin)
        .executeTakeFirstOrThrow()
      expect(
        (await move('leagueAdmin', twin, { divisionId: s1 })).status
      ).equals(200)
      const games = async (): Promise<string[]> =>
        (
          await db!
            .selectFrom('games')
            .select('id')
            .where('home_team_id', '=', teamB)
            .where('away_team_id', '=', teamA)
            .where('start_at', '=', start)
            .execute()
        ).map(row => row.id)
      expect(await games()).deep.equals([twin])
      // Filed in S2 by default, it finds the game in S1, where it was moved.
      const landed = await call(
        'leagueAdmin',
        'POST',
        `/teams/${teamA}/games`,
        {
          games: [
            {
              opponent: { teamId: teamB },
              side: 'away',
              startAt: start.toISOString(),
              externalId: { system: 'otherLeague', id: 'counts-twin-3' }
            }
          ]
        }
      )
      expect(landed.body.results[0]).deep.include({
        result: 'updated',
        gameId: twin
      })
      expect(await games()).deep.equals([twin])
      expect((await stored(twin)).division_id).equals(s1)
      const holder = await db!
        .selectFrom('external_ids')
        .select('entity_id')
        .where('system', '=', 'otherLeague')
        .where('external_id', '=', 'counts-twin-3')
        .executeTakeFirst()
      expect(holder?.entity_id).equals(twin)
    })

    it('lands a home row’s id on its twin that Counts in moved into the opponent’s division', async function () {
      const startOf = async (gameId: string): Promise<Date> =>
        (
          await db!
            .selectFrom('games')
            .select('start_at')
            .where('id', '=', gameId)
            .executeTakeFirstOrThrow()
        ).start_at
      const between = async (start: Date): Promise<string[]> =>
        (
          await db!
            .selectFrom('games')
            .select('id')
            .where('start_at', '=', start)
            .where(eb =>
              eb.or([
                eb('home_team_id', '=', teamA),
                eb('away_team_id', '=', teamA)
              ])
            )
            .execute()
        ).map(row => row.id)
      const importHome = async (
        teamId: string,
        opponentId: string,
        start: Date,
        id: string
      ): Promise<unknown> =>
        (
          await call('leagueAdmin', 'POST', `/teams/${teamId}/games`, {
            games: [
              {
                opponent: { teamId: opponentId },
                side: 'home',
                startAt: start.toISOString(),
                externalId: { system: 'otherLeague', id }
              }
            ]
          })
        ).body.results[0]

      // A at home to B, made in S1 and moved to S2: A's own home row finds it.
      const atA = await newGame({
        home_team_id: teamA,
        away_team_id: teamB,
        division_id: s1
      })
      expect(
        (await move('leagueAdmin', atA, { divisionId: s2 })).status
      ).equals(200)
      const startA = await startOf(atA)
      expect(
        await importHome(teamA, teamB, startA, 'counts-home-1')
      ).deep.include({ result: 'updated', gameId: atA })
      expect(await between(startA)).deep.equals([atA])
      expect((await stored(atA)).division_id).equals(s2)

      // B at home to A, made in S2 and moved to S1: B's home row finds it.
      const atB = await newGame()
      expect(
        (await move('leagueAdmin', atB, { divisionId: s1 })).status
      ).equals(200)
      const startB = await startOf(atB)
      expect(
        await importHome(teamB, teamA, startB, 'counts-home-2')
      ).deep.include({ result: 'updated', gameId: atB })
      expect(await between(startB)).deep.equals([atB])
      expect((await stored(atB)).division_id).equals(s1)
    })

    it('matches a moved twin in a division the caller does not administer, and never makes a second game', async function () {
      // A at home to B, made in S1 and moved to S2 by the league admin.
      const atA = await newGame({
        home_team_id: teamA,
        away_team_id: teamB,
        division_id: s1
      })
      expect(
        (await move('leagueAdmin', atA, { divisionId: s2 })).status
      ).equals(200)
      const { start_at: start, updated_at: before } = await db!
        .selectFrom('games')
        .select(['start_at', 'updated_at'])
        .where('id', '=', atA)
        .executeTakeFirstOrThrow()
      const between = async (): Promise<string[]> =>
        (
          await db!
            .selectFrom('games')
            .select('id')
            .where('start_at', '=', start)
            .where(eb =>
              eb.or([
                eb('home_team_id', '=', teamA),
                eb('away_team_id', '=', teamA)
              ])
            )
            .execute()
        ).map(row => row.id)
      const importHome = async (
        fields: Record<string, unknown>
      ): Promise<any> =>
        (
          await call('s1AndB', 'POST', `/teams/${teamA}/games`, {
            games: [
              {
                opponent: { teamId: teamB },
                side: 'home',
                startAt: start.toISOString(),
                externalId: { system: 'otherLeague', id: 'counts-unadmin-1' },
                ...fields
              }
            ]
          })
        ).body.results[0]

      const auditCount = async (): Promise<number> =>
        (
          await db!
            .selectFrom('audit_log')
            .select('id')
            .where('entity_type', '=', 'game')
            .where('entity_id', '=', atA)
            .execute()
        ).length
      // The move's own audit row, written before either import.
      expect(await audits(atA)).length.above(0)
      const audited = await auditCount()

      // S1 and B's admin, not S2's: the row that changes nothing matches,
      // writes nothing, and answers only the game's id and status, no field
      // of S2's beyond them. The caller sees the game already, as one of A's:
      // a game they could not see would answer 404 here.
      const unchanged = await importHome({})
      expect(unchanged).deep.equals({
        index: 0,
        result: 'unchanged',
        gameId: atA,
        status: 'scheduled'
      })
      expect(
        (await call('s1AndB', 'GET', `/games/${atA}/division`)).status
      ).equals(200)
      expect(
        (
          await db!
            .selectFrom('games')
            .select('updated_at')
            .where('id', '=', atA)
            .executeTakeFirstOrThrow()
        ).updated_at
      ).deep.equals(before)
      // A row that would change the game is S2's to authorize.
      const refused = await importHome({ venue: 'Demo Field 9' })
      expect(refused).deep.include({ result: 'error' })
      expect(refused.error).deep.equals({
        code: 'forbidden',
        message:
          'A hosting division administrator of Demo S2 must authorize division placement'
      })
      expect(await between()).deep.equals([atA])
      const after = await db!
        .selectFrom('games')
        .select(['division_id', 'venue', 'updated_at'])
        .where('id', '=', atA)
        .executeTakeFirstOrThrow()
      expect(after).deep.equals({
        division_id: s2,
        venue: null,
        updated_at: before
      })
      // Once it is played a row changes nothing in it, a status included.
      await db!
        .updateTable('games')
        .set({ status: 'final' })
        .where('id', '=', atA)
        .execute()
      expect(await importHome({ status: 'scheduled' })).deep.equals({
        index: 0,
        result: 'unchanged',
        gameId: atA,
        status: 'final'
      })
      expect(await between()).deep.equals([atA])
      const holder = await db!
        .selectFrom('external_ids')
        .select('entity_id')
        .where('system', '=', 'otherLeague')
        .where('external_id', '=', 'counts-unadmin-1')
        .executeTakeFirst()
      expect(holder).equals(undefined)
      expect(await auditCount()).equals(audited)
    })

    it('lands a row naming its division on a twin counting elsewhere that the caller administers, refuses a change to it, and never makes a second game', async function () {
      const between = async (start: Date): Promise<string[]> =>
        (
          await db!
            .selectFrom('games')
            .select('id')
            .where('start_at', '=', start)
            .where(eb =>
              eb.or([
                eb('home_team_id', '=', teamA),
                eb('away_team_id', '=', teamA)
              ])
            )
            .execute()
        ).map(row => row.id)
      const gamesOfA = async (): Promise<number> =>
        (
          await db!
            .selectFrom('games')
            .select('id')
            .where(eb =>
              eb.or([
                eb('home_team_id', '=', teamA),
                eb('away_team_id', '=', teamA)
              ])
            )
            .execute()
        ).length
      const importNamed = async (
        side: 'home' | 'away',
        start: Date,
        id: string,
        fields: Record<string, unknown> = {},
        who = 'leagueAdmin'
      ): Promise<any> =>
        (
          await call(who, 'POST', `/teams/${teamA}/games`, {
            games: [
              {
                opponent: { teamId: teamB },
                side,
                divisionId: s1,
                startAt: start.toISOString(),
                externalId: { system: 'otherLeague', id },
                ...fields
              }
            ]
          })
        ).body.results[0]
      const holder = async (id: string): Promise<unknown> =>
        (
          await db!
            .selectFrom('external_ids')
            .select('entity_id')
            .where('system', '=', 'otherLeague')
            .where('external_id', '=', id)
            .executeTakeFirst()
        )?.entity_id

      // A at home to B, made in S1 and moved to S2: A's home row naming S1.
      const atA = await newGame({
        home_team_id: teamA,
        away_team_id: teamB,
        division_id: s1
      })
      expect(
        (await move('leagueAdmin', atA, { divisionId: s2 })).status
      ).equals(200)
      const { start_at: startA } = await db!
        .selectFrom('games')
        .select('start_at')
        .where('id', '=', atA)
        .executeTakeFirstOrThrow()
      const refused = await importNamed('home', startA, 'counts-named-1', {
        venue: 'Demo Field 9'
      })
      expect(refused).deep.include({ result: 'error' })
      expect(refused.error).deep.equals({
        code: 'conflict',
        message:
          'This game counts in Demo S2: name Demo S2, or leave the division out'
      })
      // S1 and B's admin, not S2's: the identical row matches, unchanged,
      // and records no id of theirs.
      expect(
        await importNamed('home', startA, 'counts-named-0', {}, 's1AndB')
      ).deep.equals({
        index: 0,
        result: 'unchanged',
        gameId: atA,
        status: 'scheduled'
      })
      expect(await holder('counts-named-0')).equals(undefined)
      // The league admin administers S2: the identical row records its id on
      // the game, as a twin in its own division would, and changes nothing
      // else.
      expect(await importNamed('home', startA, 'counts-named-1')).deep.include({
        result: 'updated',
        gameId: atA,
        status: 'scheduled'
      })
      expect(await holder('counts-named-1')).equals(atA)
      expect(await between(startA)).deep.equals([atA])
      expect(
        await db!
          .selectFrom('games')
          .select(['division_id', 'venue'])
          .where('id', '=', atA)
          .executeTakeFirstOrThrow()
      ).deep.equals({ division_id: s2, venue: null })
      // Rained out: the feed sends the id at a new start, and it finds the
      // game by it and moves it, in S2, with no second game.
      const count = await gamesOfA()
      const later = new Date(startA.getTime() + 86_400_000)
      expect(await importNamed('home', later, 'counts-named-1')).deep.include({
        result: 'updated',
        gameId: atA
      })
      expect(await gamesOfA()).equals(count)
      expect(await between(later)).deep.equals([atA])
      expect((await stored(atA)).division_id).equals(s2)

      // B at home to A in S2; A's away row naming S1 lands on it too.
      const inS2 = await newGame()
      const { start_at: startB } = await db!
        .selectFrom('games')
        .select('start_at')
        .where('id', '=', inS2)
        .executeTakeFirstOrThrow()
      expect(await importNamed('away', startB, 'counts-named-2')).deep.include({
        result: 'updated',
        gameId: inS2
      })
      expect(await between(startB)).deep.equals([inS2])
      expect((await stored(inS2)).division_id).equals(s2)
      expect(await holder('counts-named-2')).equals(inS2)
    })

    for (const both of [true, false])
      it(`lands either team’s row on a crossover of two seasons that counts in ${both ? 'both' : 'one'}, its opponent given by id or by name, and never makes a second game`, async function () {
        const startOf = async (gameId: string): Promise<Date> =>
          (
            await db!
              .selectFrom('games')
              .select('start_at')
              .where('id', '=', gameId)
              .executeTakeFirstOrThrow()
          ).start_at
        const between = async (start: Date): Promise<string[]> =>
          (
            await db!
              .selectFrom('games')
              .select('id')
              .where('start_at', '=', start)
              .where(eb =>
                eb.or(
                  [teamA, teamE].flatMap(team => [
                    eb('home_team_id', '=', team),
                    eb('away_team_id', '=', team)
                  ])
                )
              )
              .execute()
          ).map(row => row.id)
        const send = async (
          who: string,
          team: { id: string; side: 'home' | 'away'; start: Date },
          opponent: { teamId: string } | { name: string },
          id: string,
          fields: Record<string, unknown> = {}
        ): Promise<any> =>
          (
            await call(who, 'POST', `/teams/${team.id}/games`, {
              games: [
                {
                  opponent,
                  side: team.side,
                  startAt: team.start.toISOString(),
                  externalId: {
                    system: 'otherLeague',
                    id: `cross-${both}-${id}`
                  },
                  ...fields
                }
              ]
            })
          ).body.results[0]
        const holder = async (id: string): Promise<unknown> =>
          (
            await db!
              .selectFrom('external_ids')
              .select('entity_id')
              .where('system', '=', 'otherLeague')
              .where('external_id', '=', `cross-${both}-${id}`)
              .executeTakeFirst()
          )?.entity_id
        const namesakes = async (): Promise<number> =>
          (
            await db!
              .selectFrom('teams')
              .select('id')
              .where('name', 'in', ['Demo A', 'Demo E'])
              .execute()
          ).length
        const teams = await namesakes()

        // E at home to A, filed in Y1; and A at home to E, filed in S1.
        const atE = await newGame({
          home_team_id: teamE,
          away_team_id: teamA,
          division_id: y1,
          cross_division_id: s1,
          counts_in_both: both
        })
        const atA = await newGame({
          home_team_id: teamA,
          away_team_id: teamE,
          division_id: s1,
          cross_division_id: y1,
          counts_in_both: both
        })
        const away = {
          id: teamA,
          side: 'away',
          start: await startOf(atE)
        } as const
        const home = {
          id: teamA,
          side: 'home',
          start: await startOf(atA)
        } as const

        // S1's admin, who does not run Y1: A's rows match both, unchanged,
        // and keep no id.
        for (const [team, gameId] of [
          [away, atE],
          [home, atA]
        ] as const)
          for (const opponent of [{ teamId: teamE }, { name: 'demo e' }])
            expect(await send('s1Admin', team, opponent, 'own')).deep.equals({
              index: 0,
              result: 'unchanged',
              gameId,
              status: 'scheduled'
            })
        expect(await holder('own')).equals(undefined)
        // What would change one asks for Y1's consent as well.
        const venue = { venue: 'Demo Field 9' }
        const hosts = {
          code: 'forbidden',
          message:
            'A hosting division administrator of Demo Y1 must authorize division placement'
        }
        const byName = { name: 'Demo E' }
        expect(
          (await send('s1Admin', away, byName, 'own', venue)).error
        ).deep.equals(hosts)
        expect(
          (
            await send('s1Admin', away, byName, 'own', {
              ...venue,
              divisionId: s1
            })
          ).error
        ).deep.equals(
          both
            ? hosts
            : {
                code: 'conflict',
                message:
                  'This game counts in Demo Y1: name Demo Y1, or leave the division out'
              }
        )
        expect(
          (await send('s1Admin', home, byName, 'own', venue)).error
        ).deep.equals({
          code: 'forbidden',
          message: 'Additional approval is required; use game proposals'
        })

        // The admin of both: each team's row takes its own id, and changes it.
        expect(
          await send('leagueAdmin', away, byName, 'away', venue)
        ).deep.include({ result: 'updated', gameId: atE })
        expect(
          await send(
            'leagueAdmin',
            { id: teamE, side: 'home', start: away.start },
            { name: 'Demo A' },
            'home'
          )
        ).deep.include({ result: 'updated', gameId: atE })
        expect(await holder('away')).equals(atE)
        expect(await holder('home')).equals(atE)
        expect(await between(away.start)).deep.equals([atE])
        expect(await between(home.start)).deep.equals([atA])

        // A game held against no one yet never moves onto it.
        expect(
          (await send('leagueAdmin', away, { name: 'TBD' }, 'unknown')).result
        ).equals('created')
        for (const opponent of [{ teamId: teamE }, byName])
          expect(
            (await send('leagueAdmin', away, opponent, 'unknown')).error
          ).deep.equals({
            code: 'conflict',
            message: 'Demo E already has this game'
          })
        expect(await namesakes()).equals(teams)
      })

    it('lands a row on a crossover that stands, then on its own division’s team of that name, and on a canceled crossover last', async function () {
      // A team of one name in A's own division, S1, and in Y1.
      const inS1 = makeId('team')
      const inY1 = makeId('team')
      const twins = [
        [s1, inS1],
        [y1, inY1]
      ] as const
      await db!
        .insertInto('teams')
        .values(
          twins.map(([, id]) => ({ id, name: 'Demo Twin', league_id: leagueZ }))
        )
        .execute()
      const plays = twins.map(([division, team]) => ({
        division_id: division,
        team_id: team
      }))
      await db!.insertInto('division_teams').values(plays).execute()
      await db!.insertInto('division_team_parents').values(plays).execute()
      /** A at home to a team of Y1, filed in S1. */
      const crossover = async (
        start: string,
        away: string,
        status: 'scheduled' | 'cancelled',
        createdAt = '2027-01-01T00:00:00Z'
      ): Promise<string> =>
        await newGame({
          home_team_id: teamA,
          away_team_id: away,
          division_id: s1,
          cross_division_id: y1,
          start_at: new Date(start),
          created_at: new Date(createdAt),
          status
        })
      const send = async (
        name: string,
        startAt: string,
        id: string
      ): Promise<any> =>
        (
          await call('leagueAdmin', 'POST', `/teams/${teamA}/games`, {
            games: [
              {
                opponent: { name },
                side: 'home',
                startAt,
                status: 'scheduled',
                externalId: { system: 'otherLeague', id: `twin-${id}` }
              }
            ]
          })
        ).body.results[0]
      const gameOf = async (id: string): Promise<unknown> =>
        await db!
          .selectFrom('games')
          .select(['away_team_id', 'status'])
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      try {
        // One canceled against Y1's: the feed's game is of the division's own.
        const first = nextStart()
        const gone = await crossover(first, inY1, 'cancelled')
        const own = await send('Demo Twin', first, 'own')
        expect(own).deep.include({ result: 'created', status: 'scheduled' })
        expect(await gameOf(own.gameId)).deep.equals({
          away_team_id: inS1,
          status: 'scheduled'
        })
        expect(await gameOf(gone)).deep.equals({
          away_team_id: inY1,
          status: 'cancelled'
        })

        // One that stands is the row's, beside an older one canceled.
        const second = nextStart()
        await crossover(second, inY1, 'cancelled')
        const standing = await crossover(
          second,
          inY1,
          'scheduled',
          '2027-01-02T00:00:00Z'
        )
        expect(await send('Demo Twin', second, 'standing')).deep.include({
          result: 'updated',
          gameId: standing
        })

        // A canceled one is found again where S1 has nobody of the name.
        const third = nextStart()
        const back = await crossover(third, teamE, 'cancelled')
        expect(await send('Demo E', third, 'back')).deep.equals({
          index: 0,
          result: 'updated',
          gameId: back,
          status: 'scheduled'
        })
      } finally {
        await db!
          .updateTable('division_teams')
          .set({ active: false })
          .where('team_id', 'in', [inS1, inY1])
          .execute()
      }
    })

    it('lands a row on its own division’s copy of a game filed in both teams’ divisions', async function () {
      // Before Counts in, an import filed a game between two divisions'
      // teams once in each: here B's copy in S2 is the older one.
      const start = new Date(nextStart())
      const copyS2 = await newGame({
        home_team_id: teamA,
        away_team_id: teamB,
        division_id: s2,
        start_at: start,
        created_at: new Date(start.getTime() - 2 * 86_400_000)
      })
      const copyS1 = await newGame({
        home_team_id: teamA,
        away_team_id: teamB,
        division_id: s1,
        start_at: start,
        created_at: new Date(start.getTime() - 86_400_000)
      })
      for (const [who, id] of [
        ['leagueAdmin', 'counts-copies-1'],
        ['s1AndB', 'counts-copies-2']
      ] as const) {
        const result = (
          await call(who, 'POST', `/teams/${teamA}/games`, {
            games: [
              {
                opponent: { teamId: teamB },
                side: 'home',
                startAt: start.toISOString(),
                externalId: { system: 'otherLeague', id }
              }
            ]
          })
        ).body.results[0]
        expect(result, who).deep.include({ result: 'updated', gameId: copyS1 })
        expect(
          (
            await db!
              .selectFrom('external_ids')
              .select('entity_id')
              .where('system', '=', 'otherLeague')
              .where('external_id', '=', id)
              .executeTakeFirst()
          )?.entity_id,
          who
        ).equals(copyS1)
      }
      expect((await stored(copyS2)).division_id).equals(s2)
    })

    it('drops a moved game’s umpire assignments in positions its new division lacks', async function () {
      const plate = 'uty_countsPlate'
      const field = 'uty_countsField'
      const level = 'ulv_countsLevel'
      await db!
        .insertInto('umpire_types')
        .values([
          { id: plate, league_id: leagueZ, name: 'Counts plate', position: 0 },
          { id: field, league_id: leagueZ, name: 'Counts field', position: 1 }
        ])
        .execute()
      await db!
        .insertInto('umpire_levels')
        .values({ id: level, league_id: leagueZ, name: 'Counts', position: 0 })
        .execute()
      await db!
        .insertInto('division_umpire_requirements')
        .values([
          { division_id: s1, level_id: level },
          { division_id: s2, level_id: level }
        ])
        .execute()
      // S2 needs a plate and a field umpire, S1 a plate umpire only.
      await db!
        .insertInto('division_umpire_type_requirements')
        .values(
          [
            [s1, plate, 1],
            [s1, field, 0],
            [s2, plate, 1],
            [s2, field, 1]
          ].map(([division, type, required]) => ({
            division_id: division as string,
            type_id: type as string,
            required_count: required as number,
            optional_count: 0
          }))
        )
        .execute()
      const people = await db!
        .selectFrom('users')
        .select(['id', 'display_name'])
        .where('display_name', 'in', ['counts s2Admin', 'counts bMember'])
        .orderBy('display_name')
        .execute()
      const [umpireB, umpireS2] = people.map(person => person.id)
      const managed = async (on: boolean): Promise<void> => {
        await db!
          .updateTable('leagues')
          .set({ umpire_management: on })
          .where('id', '=', leagueZ)
          .execute()
      }
      await managed(true)
      try {
        const gameId = await newGame()
        await db!
          .insertInto('umpire_assignments')
          .values([
            {
              game_id: gameId,
              slot: `${plate}:1`,
              user_id: umpireS2,
              assigned_by: umpireS2
            },
            {
              game_id: gameId,
              slot: `${field}:1`,
              user_id: umpireB,
              assigned_by: umpireS2
            }
          ])
          .execute()
        const held = async (): Promise<string[]> =>
          (
            await db!
              .selectFrom('umpire_assignments')
              .select('slot')
              .where('game_id', '=', gameId)
              .orderBy('slot')
              .execute()
          ).map(row => row.slot)
        expect(await held()).deep.equals([`${field}:1`, `${plate}:1`])
        expect(
          (await move('leagueAdmin', gameId, { divisionId: s1 })).status
        ).equals(200)
        expect(await held()).deep.equals([`${plate}:1`])
        // The audit row is committed with the move, before it answers.
        const audited = await db!
          .selectFrom('audit_log')
          .select(['before', 'after'])
          .where('entity_type', '=', 'game')
          .where('entity_id', '=', gameId)
          .execute()
        expect(audited).deep.equals([
          { before: { divisionId: s2 }, after: { divisionId: s1 } }
        ])
        // Back to S2, which has the plate position: nothing more is dropped.
        expect(
          (await move('leagueAdmin', gameId, { divisionId: s2 })).status
        ).equals(200)
        expect(await held()).deep.equals([`${plate}:1`])
      } finally {
        await managed(false)
      }
    })

    it('files a game in the division a row names, as before, even one neither team plays in', async function () {
      for (const division of [s1, s3]) {
        const answer = await call(
          'leagueAdmin',
          'POST',
          `/teams/${teamA}/games`,
          {
            games: [
              {
                opponent: { teamId: teamB },
                side: 'away',
                divisionId: division,
                startAt: nextStart()
              }
            ]
          }
        )
        const row = answer.body.results[0]
        expect(row.result, division).equals('created')
        const game = await db!
          .selectFrom('games')
          .select(['division_id', 'home_team_id', 'away_team_id'])
          .where('id', '=', row.gameId)
          .executeTakeFirstOrThrow()
        expect(game, division).deep.equals({
          division_id: division,
          home_team_id: teamB,
          away_team_id: teamA
        })
      }
    })
  })
})
