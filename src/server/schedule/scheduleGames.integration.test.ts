import { expect } from 'chai'
import { type Kysely, type Selectable, sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'
import { Pool } from 'pg'

import { asPostEventsBody } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import type {
  ScheduleGameResult,
  ScheduleGamesResponse
} from '../../common/scheduleGames'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import type { Database, GamesTable } from '../db/database'
import { makeDatabase } from '../db/database'
import { postGamePlays } from '../events/postPlays'
import {
  mayScheduleIn,
  scheduleGames,
  type ScheduleRights
} from './scheduleGames'

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_schedule_${process.pid}_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const SITE: ScheduleRights = {
  siteAdmin: true,
  teamAdminIds: new Set(),
  divisionIds: new Set()
}

describe('scheduling a team’s games', function () {
  this.timeout(60000)

  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  const summer = makeId('division')
  const fall = makeId('division')
  const lateSummer = makeId('division')
  const harbor = makeId('team')
  const rival = makeId('team')
  const sealions = makeId('team')
  const outsiders = makeId('team')
  const merged = makeId('team')
  const mergedInto = makeId('team')
  const others = makeId('team')
  const loner = makeId('team')

  const post = async (
    rows: unknown[],
    options: { teamId?: string; rights?: ScheduleRights } = {}
  ): Promise<ScheduleGamesResponse> => {
    // Historical import fixtures predate explicit custody; production data is
    // assigned by the ownership preflight rather than guessed by the service.
    await db!
      .updateTable('teams')
      .set({ custodian_type: 'division', custodian_id: summer })
      .where('kind', '=', 'external')
      .where('custodian_id', 'is', null)
      .execute()
    if (options.rights != null && !options.rights.siteAdmin) {
      await db!
        .deleteFrom('scope_roles')
        .where('user_id', '=', userIdOfGumbo(902))
        .execute()
      for (const id of options.rights.divisionIds)
        await db!
          .insertInto('scope_roles')
          .values({
            id: makeId('scopeRole'),
            user_id: userIdOfGumbo(902),
            scope_type: 'division',
            scope_id: id,
            role: 'admin'
          })
          .execute()
      for (const id of options.rights.teamAdminIds)
        await db!
          .insertInto('scope_roles')
          .values({
            id: makeId('scopeRole'),
            user_id: userIdOfGumbo(902),
            scope_type: 'team',
            scope_id: id,
            role: 'admin'
          })
          .execute()
    }
    return await scheduleGames(db!, {
      teamId: options.teamId ?? harbor,
      rows,
      actor: {
        userId: userIdOfGumbo(
          options.rights != null && !options.rights.siteAdmin ? 902 : 901
        ),
        isAdmin: false,
        scopes: []
      }
    })
  }

  const gamesCount = async (): Promise<number> =>
    Number(
      (
        await db!
          .selectFrom('games')
          .select(eb => eb.fn.countAll().as('n'))
          .executeTakeFirstOrThrow()
      ).n
    )

  const game = async (id: string): Promise<Selectable<GamesTable>> =>
    await db!
      .selectFrom('games')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()

  const idOf = (result: ScheduleGameResult): string => {
    if (result.result === 'error') throw new Error(result.error.message)
    return result.gameId
  }

  before(async function () {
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
    const pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(scratchUrl)
    await db
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: true })
      .execute()
    await insertFixtureUsers(db, [
      {
        id: userIdOfGumbo(901),
        legacyId: 'usr_schedule_node',
        display_name: 'Babe Ruth',
        login_enabled: true,
        is_admin: true
      },
      {
        id: userIdOfGumbo(902),
        legacyId: 'usr_schedule_division',
        display_name: 'Lou Gehrig',
        login_enabled: true
      }
    ])
    await db
      .insertInto('divisions')
      .values([
        {
          id: summer,
          name: 'Summer 2026',
          year: 2026,
          starts_on: '2026-07-01',
          ends_on: '2026-09-13'
        },
        {
          id: fall,
          name: 'Fall 2026',
          year: 2026,
          starts_on: '2026-10-01',
          ends_on: '2026-12-15'
        },
        // Overlaps the end of summer and starts later: it wins there.
        {
          id: lateSummer,
          name: 'Late Summer 2026',
          year: 2026,
          starts_on: '2026-09-01',
          ends_on: '2026-09-10'
        }
      ])
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: harbor, name: 'Harbor Herons 11U' },
        { id: rival, name: 'Hawks' },
        { id: sealions, name: 'Sea Lions (Gehrig)' },
        { id: outsiders, name: 'Outsiders', kind: 'external' },
        { id: mergedInto, name: 'Alta Hawks' },
        {
          id: merged,
          name: 'NP5 Ruth',
          kind: 'external',
          merged_into: mergedInto
        },
        { id: others, name: 'Others' },
        { id: loner, name: 'Loner' }
      ])
      .execute()
    await db
      .insertInto('division_teams')
      .values([
        { division_id: summer, team_id: harbor },
        { division_id: summer, team_id: rival },
        { division_id: summer, team_id: sealions },
        { division_id: fall, team_id: harbor },
        { division_id: lateSummer, team_id: harbor },
        { division_id: summer, team_id: others }
      ])
      .execute()
    await db
      .insertInto('division_team_parents')
      .values({ division_id: summer, team_id: harbor })
      .execute()
  })

  after(async function () {
    if (db != null) await db.destroy()
    if (admin != null) {
      try {
        // Pool.end can resolve before the sockets have finished closing.
        // A normal drop lets them drain without emitting termination errors.
        const deadline = Date.now() + 5000
        for (;;) {
          try {
            await admin.query(`drop database if exists ${scratchName}`)
            break
          } catch (error) {
            if (
              (error as { code?: string }).code !== '55006' ||
              Date.now() >= deadline
            )
              throw error
            await new Promise(resolve => setTimeout(resolve, 50))
          }
        }
      } finally {
        await admin.end()
      }
    }
  })

  let hour = 0
  /** A fresh time in July for each test, so no two rows twin by accident. */
  const nextStart = (): string => {
    hour += 1
    return new Date(Date.UTC(2026, 6, 2, 0) + hour * 3_600_000).toISOString()
  }
  beforeEach(function () {
    if (db == null) this.skip()
  })

  it('creates an external opponent from the api, once per name', async function () {
    const answer = await post([
      { opponent: { name: 'Dunlins' }, side: 'home', startAt: nextStart() },
      { opponent: { name: ' DUNLINS ' }, side: 'away', startAt: nextStart() },
      { opponent: { name: 'Dunlins 2' }, side: 'home', startAt: nextStart() }
    ])
    expect(answer.counts).deep.equals({
      created: 3,
      updated: 0,
      unchanged: 0,
      error: 0
    })
    const [first, second, third] = await Promise.all(
      answer.results.map(async r => await game(idOf(r)))
    )
    expect(first.home_team_id).equals(harbor)
    expect(second.away_team_id).equals(harbor)
    // The same name, but for case and spacing, is the same team; a trailing
    // number makes another.
    expect(second.home_team_id).equals(first.away_team_id)
    expect(third.away_team_id).not.equals(first.away_team_id)
    expect(first.division_id).equals(summer)
    expect(first.status).equals('scheduled')
    const team = await db!
      .selectFrom('teams')
      .select(['name', 'kind', 'created_from'])
      .where('id', '=', first.away_team_id)
      .executeTakeFirstOrThrow()
    expect(team).deep.equals({
      name: 'Dunlins',
      kind: 'external',
      created_from: 'api'
    })
  })

  it('finds a same-division rival by its name only, never by a coach or a number', async function () {
    const answer = await post([
      { opponent: { name: ' hawks ' }, side: 'home', startAt: nextStart() },
      {
        opponent: { name: 'sea lions (GEHRIG)' },
        side: 'home',
        startAt: nextStart()
      },
      { opponent: { name: 'Outsiders' }, side: 'home', startAt: nextStart() },
      { opponent: { name: 'Hawks 2' }, side: 'home', startAt: nextStart() },
      { opponent: { name: 'NP3 Gehrig' }, side: 'home', startAt: nextStart() },
      {
        opponent: { name: 'Sea Lions (Ruth)' },
        side: 'home',
        startAt: nextStart()
      }
    ])
    const opponents = await Promise.all(
      answer.results.map(async r => (await game(idOf(r))).away_team_id)
    )
    expect(opponents.slice(0, 3)).deep.equals([rival, sealions, outsiders])
    // Each of the others is a new external team of its own name.
    const made = await db!
      .selectFrom('teams')
      .select(['id', 'name', 'kind'])
      .where('id', 'in', opponents.slice(3))
      .orderBy('name')
      .execute()
    expect(made.map(team => [team.name, team.kind])).deep.equals([
      ['Hawks 2', 'external'],
      ['NP3 Gehrig', 'external'],
      ['Sea Lions (Ruth)', 'external']
    ])
  })

  it('refuses a row naming the team itself exactly, and not one sharing only a coach', async function () {
    const coach = makeId('team')
    await db!
      .insertInto('teams')
      .values({ id: coach, name: 'Coach Musial 11U' })
      .execute()
    await db!
      .insertInto('division_teams')
      .values({ division_id: summer, team_id: coach })
      .execute()
    const answer = await post(
      [
        {
          opponent: { name: ' coach  MUSIAL 11u ' },
          side: 'home',
          startAt: nextStart()
        },
        {
          opponent: { name: 'NP7 Musial' },
          side: 'home',
          startAt: nextStart()
        }
      ],
      { teamId: coach }
    )
    expect(answer.results[0]).deep.include({ result: 'error' })
    expect(answer.results[1]).deep.include({ result: 'created' })
  })

  it('records an external id and recognises it again', async function () {
    const row = {
      opponent: { name: 'Rattlers' },
      side: 'away',
      startAt: nextStart(),
      externalId: { system: 'otherLeague', id: 'ol-1' }
    }
    const first = await post([row])
    expect(first.results[0].result).equals('created')
    const gameId = idOf(first.results[0])
    const ids = await db!
      .selectFrom('external_ids')
      .select(['system', 'kind', 'external_id', 'entity_id'])
      .where('external_id', '=', 'ol-1')
      .execute()
    expect(ids).deep.equals([
      {
        system: 'otherLeague',
        kind: 'event',
        external_id: 'ol-1',
        entity_id: gameId
      }
    ])
    const count = await gamesCount()
    const again = await post([row])
    expect(again.results[0]).deep.equals({
      index: 0,
      result: 'unchanged',
      gameId,
      status: 'scheduled'
    })
    expect(await gamesCount()).equals(count)
  })

  it('matches an id held under other kinds', async function () {
    const gameId = makeId('game')
    await db!
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: harbor,
        away_team_id: rival,
        division_id: summer,
        start_at: new Date(nextStart())
      })
      .execute()
    const start = (await game(gameId)).start_at
    await db!
      .insertInto('external_ids')
      .values(
        ['game', 'teamEvent'].map(kind => ({
          id: makeId('externalId'),
          entity_type: 'game',
          entity_id: gameId,
          system: 'acme',
          kind,
          external_id: 'ext-held'
        }))
      )
      .execute()
    const count = await gamesCount()
    const answer = await post([
      {
        startAt: new Date(start).toISOString(),
        externalId: { system: 'acme', id: 'ext-held', kind: 'teamEvent' }
      }
    ])
    expect(answer.results[0]).deep.equals({
      index: 0,
      result: 'unchanged',
      gameId,
      status: 'scheduled'
    })
    expect(await gamesCount()).equals(count)
  })

  it('takes the game that holds an id under the row’s own kind before one that holds it under another', async function () {
    const held: Record<string, string> = {}
    for (const kind of ['event', 'match']) {
      const id = makeId('game')
      held[kind] = id
      await db!
        .insertInto('games')
        .values({
          id,
          home_team_id: harbor,
          away_team_id: rival,
          division_id: summer,
          start_at: new Date(nextStart())
        })
        .execute()
      await db!
        .insertInto('external_ids')
        .values({
          id: makeId('externalId'),
          entity_type: 'game',
          entity_id: id,
          system: 'acme',
          kind,
          external_id: 'ext-two-kinds'
        })
        .execute()
    }
    for (const kind of ['event', 'match']) {
      const answer = await post([
        {
          startAt: (await game(held[kind])).start_at.toISOString(),
          externalId: { system: 'acme', id: 'ext-two-kinds', kind }
        }
      ])
      expect(answer.results[0]).deep.include({
        result: 'unchanged',
        gameId: held[kind]
      })
    }
  })

  it('moves, re-venues, cancels and restores a held game, and records a new kind', async function () {
    const externalId = { system: 'otherLeague', id: 'ol-move' }
    const created = await post([
      {
        opponent: { name: 'Movers' },
        side: 'home',
        startAt: nextStart(),
        venue: 'Field 1',
        externalId
      }
    ])
    const gameId = idOf(created.results[0])
    const before = await game(gameId)
    const later = nextStart()

    const moved = await post([{ startAt: later, externalId }])
    expect(moved.results[0]).deep.include({
      result: 'updated',
      status: 'scheduled'
    })
    let now = await game(gameId)
    expect(new Date(now.start_at).toISOString()).equals(later)
    expect(now.venue).equals('Field 1')
    expect([now.home_team_id, now.away_team_id]).deep.equals([
      before.home_team_id,
      before.away_team_id
    ])

    expect(
      (await post([{ startAt: later, venue: 'Field 2', externalId }]))
        .results[0].result
    ).equals('updated')
    expect((await game(gameId)).venue).equals('Field 2')

    const cancelled = await post([
      { startAt: later, status: 'cancelled', externalId }
    ])
    expect(cancelled.results[0]).deep.include({
      result: 'updated',
      status: 'cancelled'
    })
    const restored = await post([
      { startAt: later, status: 'scheduled', externalId }
    ])
    expect(restored.results[0]).deep.include({
      result: 'updated',
      status: 'scheduled'
    })
    now = await game(gameId)
    expect(now.status).equals('scheduled')

    const newKind = await post([
      { startAt: later, externalId: { ...externalId, kind: 'teamEvent' } }
    ])
    expect(newKind.results[0].result).equals('updated')
    const kinds = await db!
      .selectFrom('external_ids')
      .select(['kind'])
      .where('external_id', '=', 'ol-move')
      .orderBy('kind')
      .execute()
    expect(kinds.map(row => row.kind)).deep.equals(['event', 'teamEvent'])
  })

  it('sets a game’s fence on create, changes it on a held game, and keeps it otherwise', async function () {
    const externalId = { system: 'otherLeague', id: 'ol-fence' }
    const startAt = nextStart()
    const created = await post([
      {
        opponent: { name: 'Fencers' },
        side: 'home',
        startAt,
        externalId,
        fenceDistanceFt: 185
      },
      { opponent: { name: 'Fencers' }, side: 'away', startAt: nextStart() }
    ])
    const gameId = idOf(created.results[0])
    expect((await game(gameId)).fence_distance_ft).equals(185)
    // A row that does not give one leaves it to the division.
    expect((await game(idOf(created.results[1]))).fence_distance_ft).equals(
      null
    )

    const same = await post([{ startAt, externalId, fenceDistanceFt: 185 }])
    expect(same.results[0].result).equals('unchanged')
    const resized = await post([{ startAt, externalId, fenceDistanceFt: 210 }])
    expect(resized.results[0]).deep.include({
      result: 'updated',
      status: 'scheduled'
    })
    expect((await game(gameId)).fence_distance_ft).equals(210)
    expect((await post([{ startAt, externalId }])).results[0].result).equals(
      'unchanged'
    )
    expect((await game(gameId)).fence_distance_ft).equals(210)

    // A cancelled game is still a scheduled one's field.
    await post([{ startAt, externalId, status: 'cancelled' }])
    const cancelled = await post([
      { startAt, externalId, fenceDistanceFt: 195 }
    ])
    expect(cancelled.results[0]).deep.include({
      result: 'updated',
      status: 'cancelled'
    })
    expect((await game(gameId)).fence_distance_ft).equals(195)

    // Plays posted to it fix its field, cancelled or not.
    const play = {
      about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
      result: { eventType: 'stolen_base', awayScore: null, homeScore: null }
    }
    const { away_team_id: battingTeamId } = await game(gameId)
    await sql`insert into events (id, "gameId", "battingTeamId", gumbo)
      values (${makeId('event')}, ${gameId}, ${battingTeamId}, ${JSON.stringify(play)}::jsonb)`.execute(
      db!
    )
    const played = await post([{ startAt, externalId, fenceDistanceFt: 205 }])
    expect(played.results[0].result).equals('unchanged')
    expect((await game(gameId)).fence_distance_ft).equals(195)

    // Once it is being played, or has been, the field is what it was.
    for (const status of ['inProgress', 'final'] as const) {
      await db!
        .updateTable('games')
        .set({ status })
        .where('id', '=', gameId)
        .execute()
      const answer = await post([{ startAt, externalId, fenceDistanceFt: 300 }])
      expect(answer.results[0].result, status).equals('unchanged')
      expect((await game(gameId)).fence_distance_ft, status).equals(195)
    }

    const refused = await post([
      { startAt: nextStart(), externalId, fenceDistanceFt: 601 }
    ])
    expect(refused.results[0]).deep.include({ result: 'error' })
  })

  it('keeps the fence a first post fixed while a row waited on it', async function () {
    const play = {
      about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
      result: { eventType: 'stolen_base', awayScore: null, homeScore: null }
    }
    // A post puts a scheduled game under way; a cancelled one stays so.
    for (const [status, after] of [
      ['scheduled', 'inProgress'],
      ['cancelled', 'cancelled']
    ] as const) {
      const externalId = { system: 'otherLeague', id: `ol-race-${status}` }
      const startAt = nextStart()
      const created = await post([
        {
          opponent: { name: 'Racers' },
          side: 'home',
          startAt,
          externalId,
          status,
          fenceDistanceFt: 230
        }
      ])
      const gameId = idOf(created.results[0])
      let answer: ReturnType<typeof post> | undefined
      await db!.transaction().execute(async trx => {
        await trx
          .selectFrom('games')
          .select('id')
          .where('id', '=', gameId)
          .forUpdate()
          .execute()
        const { away_team_id: battingTeamId } = await game(gameId)
        await sql`insert into events (id, "gameId", "battingTeamId", gumbo)
          values (${makeId('event')}, ${gameId}, ${battingTeamId}, ${JSON.stringify(play)}::jsonb)`.execute(
          trx
        )
        await trx
          .updateTable('games')
          .set({ status: after })
          .where('id', '=', gameId)
          .execute()
        answer = post([{ startAt, externalId, fenceDistanceFt: 500 }])
        await new Promise(resolve => setTimeout(resolve, 200))
      })
      const { results } = await answer!
      expect(results[0], status).deep.include({
        result: 'unchanged',
        status: after
      })
      expect((await game(gameId)).fence_distance_ft, status).equals(230)
    }
  })

  it('leaves a game in progress or final as it is', async function () {
    for (const status of ['inProgress', 'final'] as const) {
      const externalId = { system: 'otherLeague', id: `ol-${status}` }
      const created = await post([
        {
          opponent: { name: 'Players' },
          side: 'home',
          startAt: nextStart(),
          externalId
        }
      ])
      const gameId = idOf(created.results[0])
      await db!
        .updateTable('games')
        .set({ status })
        .where('id', '=', gameId)
        .execute()
      const before = await game(gameId)
      const answer = await post([
        {
          startAt: nextStart(),
          venue: 'Elsewhere',
          status: 'cancelled',
          externalId: { ...externalId, kind: 'other' }
        }
      ])
      expect(answer.results[0]).deep.equals({
        index: 0,
        result: 'unchanged',
        gameId,
        status
      })
      expect(await game(gameId)).deep.equals(before)
    }
  })

  // U8b: a head coach's lineup saved before the game begins is the at-bat
  // in progress, and the game stays scheduled.
  it('still moves a game whose lineup was saved before it began', async function () {
    const externalId = { system: 'otherLeague', id: 'ol-lineup' }
    const created = await post([
      {
        opponent: { name: 'Lineups' },
        side: 'home',
        startAt: nextStart(),
        externalId
      }
    ])
    const gameId = idOf(created.results[0])
    await postGamePlays(
      db!,
      gameId,
      asPostEventsBody({
        mode: 'live',
        source: { system: 'teamstation' },
        plays: [],
        currentPlay: {
          about: {
            atBatIndex: 0,
            inning: 1,
            halfInning: 'top',
            isComplete: false
          },
          matchup: { batter: { fullName: 'Judge' } },
          playEvents: []
        }
      })
    )
    const before = await game(gameId)
    expect(before.status).equals('scheduled')
    expect(before.currentPlay).not.equals(null)
    const later = nextStart()
    const moved = await post([{ startAt: later, venue: 'Field 4', externalId }])
    expect(moved.results[0]).deep.include({
      result: 'updated',
      status: 'scheduled'
    })
    const now = await game(gameId)
    expect(new Date(now.start_at).toISOString()).equals(later)
    expect(now.venue).equals('Field 4')
    expect(now.currentPlay).deep.equals(before.currentPlay)
  })

  it('refuses an id on a game the team does not play in', async function () {
    const gameId = makeId('game')
    const start = new Date(nextStart())
    await db!
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: rival,
        away_team_id: sealions,
        division_id: summer,
        start_at: start
      })
      .execute()
    await db!
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'game',
        entity_id: gameId,
        system: 'otherLeague',
        kind: 'event',
        external_id: 'ol-theirs'
      })
      .execute()
    const answer = await post([
      {
        startAt: nextStart(),
        status: 'cancelled',
        externalId: { system: 'otherLeague', id: 'ol-theirs' }
      }
    ])
    expect(answer.results[0]).deep.include({ result: 'error' })
    expect(
      (answer.results[0] as { error: { code: string } }).error.code
    ).equals('conflict')
    expect((await game(gameId)).status).equals('scheduled')
  })

  it('lands an id on its twin, and a row with no id makes a second game', async function () {
    const start = nextStart()
    const twinId = makeId('game')
    await db!
      .insertInto('games')
      .values({
        id: twinId,
        home_team_id: rival,
        away_team_id: harbor,
        division_id: summer,
        start_at: new Date(start)
      })
      .execute()
    const count = await gamesCount()
    const answer = await post([
      {
        opponent: { teamId: rival },
        side: 'away',
        startAt: start,
        externalId: { system: 'otherLeague', id: 'twin-1' }
      }
    ])
    expect(answer.results[0]).deep.equals({
      index: 0,
      result: 'updated',
      gameId: twinId,
      status: 'scheduled'
    })
    expect(await gamesCount()).equals(count)
    const held = await db!
      .selectFrom('external_ids')
      .select(['entity_id'])
      .where('external_id', '=', 'twin-1')
      .executeTakeFirstOrThrow()
    expect(held.entity_id).equals(twinId)

    // The twin's side is the other way round: the reversed pair still twins.
    const second = await post([
      {
        opponent: { name: 'Hawks' },
        side: 'home',
        startAt: start,
        externalId: { system: 'otherLeague', id: 'twin-2' }
      }
    ])
    expect(idOf(second.results[0])).equals(twinId)

    const doubleheader = await post([
      { opponent: { teamId: rival }, side: 'away', startAt: start }
    ])
    expect(doubleheader.results[0].result).equals('created')
    expect(await gamesCount()).equals(count + 1)
  })

  it('creates a game every time a row has no external id', async function () {
    const row = {
      opponent: { name: 'Dunlins' },
      side: 'home',
      startAt: nextStart()
    }
    const count = await gamesCount()
    const first = await post([row])
    const second = await post([row])
    expect(idOf(first.results[0])).not.equals(idOf(second.results[0]))
    expect(await gamesCount()).equals(count + 2)
  })

  it('requires an explicit division when reference dates or years are ambiguous', async function () {
    const divisionOf = async (row: object): Promise<string | null> => {
      const answer = await post([
        { opponent: { name: 'Dunlins' }, side: 'home', ...row }
      ])
      return (await game(idOf(answer.results[0]))).division_id
    }
    expect(await divisionOf({ startAt: '2026-10-20T17:00:00Z' })).equals(fall)
    const ambiguous = await post([
      {
        opponent: { name: 'Dunlins' },
        side: 'home',
        startAt: '2026-09-05T17:00:00Z'
      }
    ])
    expect(ambiguous.results[0]).deep.include({ result: 'error' })
    expect(
      await divisionOf({
        startAt: '2026-09-05T17:00:00Z',
        divisionId: lateSummer
      })
    ).equals(lateSummer)
    // Wall-clock day of the offset, not UTC — evening on summer's last day.
    expect(await divisionOf({ startAt: '2026-09-13T19:00:00-07:00' })).equals(
      summer
    )
    const ambiguousYear = await post([
      {
        opponent: { name: 'Dunlins' },
        side: 'home',
        startAt: '2026-09-19T17:00:00Z'
      }
    ])
    expect(ambiguousYear.results[0]).deep.include({ result: 'error' })
    expect(
      await divisionOf({ startAt: '2026-10-20T17:00:00Z', divisionId: summer })
    ).equals(summer)

    const notIn = await post([
      {
        opponent: { name: 'Dunlins' },
        side: 'home',
        startAt: nextStart(),
        divisionId: makeId('division')
      }
    ])
    expect(notIn.results[0]).deep.include({ result: 'error' })
    expect((notIn.results[0] as { error: { code: string } }).error.code).equals(
      'notFound'
    )

    const none = await post([
      {
        opponent: { name: 'Dunlins' },
        side: 'home',
        startAt: '2027-05-01T17:00:00Z'
      }
    ])
    expect(none.results[0]).deep.equals({
      index: 0,
      result: 'error',
      error: {
        code: 'noDivision',
        message: 'Harbor Herons 11U has no division in 2027: send divisionId'
      }
    })
  })

  it('refuses a bad opponent', async function () {
    const codes = async (
      opponent: unknown,
      side: unknown = 'home'
    ): Promise<string> => {
      const row = side === 'none' ? { opponent } : { opponent, side }
      const answer = await post([{ ...row, startAt: nextStart() }])
      const result = answer.results[0]
      return result.result === 'error'
        ? `${result.error.code}: ${result.error.message}`
        : result.result
    }
    expect(await codes({ teamId: makeId('team') })).matches(/^notFound/)
    expect(await codes({ teamId: harbor })).matches(/^conflict/)
    expect(await codes({ teamId: merged })).equals(
      `conflict: Team ${merged} was merged into ${mergedInto}`
    )
    expect(await codes({ name: 'Harbor Herons 11U' })).matches(/^conflict/)
    expect(await codes({ name: 'Dunlins' }, 'none')).equals(
      'invalid: opponent and side are needed to create a game'
    )
    const noOpponent = await post([{ side: 'home', startAt: nextStart() }])
    expect(noOpponent.results[0]).deep.include({ result: 'error' })
  })

  it('names an opponent by id and records the id it carries on it, when free', async function () {
    const pelicans = makeId('team')
    const cormorants = makeId('team')
    const terns = makeId('team')
    await db!
      .insertInto('teams')
      .values([
        { id: pelicans, name: 'Pelicans', kind: 'external' },
        { id: cormorants, name: 'Cormorants', kind: 'external' },
        { id: terns, name: 'Terns', kind: 'external' }
      ])
      .execute()
    const key = (id: string): object => ({
      system: 'scoreKeeper',
      kind: 'opponent',
      id
    })
    const holders = async (id: string): Promise<string[]> =>
      (
        await db!
          .selectFrom('external_ids')
          .select('entity_id')
          .where('system', '=', 'scoreKeeper')
          .where('kind', '=', 'opponent')
          .where('external_id', '=', id)
          .execute()
      ).map(row => row.entity_id)
    const row = (opponent: object): object => ({
      opponent,
      side: 'home',
      startAt: nextStart()
    })

    // A free id goes on the external team the row names.
    const first = await post([
      row({ teamId: pelicans, externalId: key('sk-1') })
    ])
    expect(first.results[0]).deep.include({ result: 'created' })
    expect((await game(idOf(first.results[0]))).away_team_id).equals(pelicans)
    expect(await holders('sk-1')).deep.equals([pelicans])

    // Held by another team, the id stays there, and the game goes on the
    // team the row names.
    const second = await post([
      row({ teamId: cormorants, externalId: key('sk-1') })
    ])
    expect((await game(idOf(second.results[0]))).away_team_id).equals(
      cormorants
    )
    expect(await holders('sk-1')).deep.equals([pelicans])

    // A full team never takes one.
    const full = await post([row({ teamId: rival, externalId: key('sk-2') })])
    expect((await game(idOf(full.results[0]))).away_team_id).equals(rival)
    expect(await holders('sk-2')).deep.equals([])

    // Two rows in one call naming two teams with one free id: it is
    // recorded once, on the first.
    const both = await post([
      row({ teamId: cormorants, externalId: key('sk-3') }),
      row({ teamId: terns, externalId: key('sk-3') })
    ])
    expect(both.counts.created).equals(2)
    expect(await holders('sk-3')).deep.equals([cormorants])

    // Refused as a bare id is, recording nothing.
    const refused = await post([
      row({ teamId: makeId('team'), externalId: key('sk-4') }),
      row({ teamId: harbor, externalId: key('sk-4') }),
      row({ teamId: merged, externalId: key('sk-4') })
    ])
    expect(
      refused.results.map(result =>
        result.result === 'error' ? result.error.code : result.result
      )
    ).deep.equals(['notFound', 'conflict', 'conflict'])
    expect(await holders('sk-4')).deep.equals([])

    // A placeholder names no team, so it takes no id, named by id or not.
    const tbd = makeId('team')
    await db!
      .insertInto('teams')
      .values({
        id: tbd,
        name: 'TBD 0a0b0c0d 2026-07-02 18:00',
        kind: 'external'
      })
      .execute()
    const placeholder = await post([
      row({ teamId: tbd, externalId: key('sk-5') })
    ])
    expect((await game(idOf(placeholder.results[0]))).away_team_id).equals(tbd)
    expect(await holders('sk-5')).deep.equals([])
  })

  it('makes a new opponent by newName without looking for one by name, once per external id', async function () {
    const named = async (name: string): Promise<string[]> =>
      (
        await db!
          .selectFrom('teams')
          .select('id')
          .where('name', '=', name)
          .orderBy('created_at')
          .execute()
      ).map(row => row.id)
    const externalId = { system: 'scoreKeeper', kind: 'opponent', id: 'new-1' }
    const event = { system: 'scoreKeeper', kind: 'event', id: 'new-game-1' }
    const row = (opponent: object, change: object = {}): object => ({
      opponent,
      side: 'home',
      startAt: nextStart(),
      ...change
    })
    const old = makeId('team')
    await db!
      .insertInto('teams')
      .values({ id: old, name: 'New Gulls', kind: 'external' })
      .execute()

    // A team of that name is there, and is not taken for it.
    const startAt = nextStart()
    const first = { startAt, externalId: event }
    const made = await post([
      row({ newName: 'New Gulls', externalId }, first),
      // The same id in the same call: the team just made.
      row({ newName: 'New Gulls, again', externalId })
    ])
    expect(made.counts.created).equals(2)
    const [gulls, again] = await Promise.all(
      made.results.map(async each => (await game(idOf(each))).away_team_id)
    )
    expect(gulls).not.equals(old)
    expect(again).equals(gulls)
    expect((await named('New Gulls')).sort()).deep.equals([old, gulls].sort())
    expect(await named('New Gulls, again')).deep.equals([])

    // Sent again, the game that is there keeps the opponent its id names.
    const resent = await post([
      row({ newName: 'New Gulls', externalId }, first)
    ])
    expect(resent.results[0]).deep.include({
      result: 'unchanged',
      gameId: idOf(made.results[0])
    })
    // One that is there takes a new opponent only with an id to know it by.
    const refused = await post([row({ newName: 'New Gulls' }, first)])
    expect(refused.results[0]).nested.include({ 'error.code': 'invalid' })
    const moved = await post([
      row(
        {
          newName: 'New Gulls',
          externalId: { ...externalId, id: 'new-2' }
        },
        first
      )
    ])
    expect(moved.results[0]).deep.include({ result: 'updated' })
    const third = (await game(idOf(made.results[0]))).away_team_id
    expect([old, gulls]).not.include(third)
    expect(await named('New Gulls')).lengthOf(3)

    // A name that says nothing keeps its id too: one team, however often sent.
    const unknown = row(
      { newName: 'TBD', externalId: { ...externalId, id: 'new-tbd' } },
      { startAt: nextStart(), externalId: { ...event, id: 'new-game-tbd' } }
    )
    const tbds = (await named('TBD')).length
    const [tbd, same] = [await post([unknown]), await post([unknown])]
    expect(tbd.results[0]).deep.include({ result: 'created' })
    expect(same.results[0]).deep.include({ result: 'unchanged' })
    expect(await named('TBD')).lengthOf(tbds + 1)
    // An id that is on something else could not find the team again.
    const taken = await post([row({ newName: 'New Terns', externalId: event })])
    expect(taken.results[0]).nested.include({ 'error.code': 'conflict' })
    expect(await named('New Terns')).deep.equals([])

    // Without an id, each new game's opponent is a team of its own.
    const twice = await post([
      row({ newName: 'New Plovers' }),
      row({ newName: 'New Plovers' })
    ])
    expect(twice.counts.created).equals(2)
    expect(await named('New Plovers')).lengthOf(2)
  })

  it('follows a merged team a name finds', async function () {
    const answer = await post([
      { opponent: { name: 'NP5 Ruth' }, side: 'home', startAt: nextStart() }
    ])
    expect((await game(idOf(answer.results[0]))).away_team_id).equals(
      mergedInto
    )
  })

  it('answers every row in order, applying the good around a bad one', async function () {
    const count = await gamesCount()
    const answer = await post([
      { opponent: { name: 'Dunlins' }, side: 'home', startAt: nextStart() },
      {
        opponent: { name: 'Dunlins' },
        side: 'home',
        startAt: '2026-10-03 17:00'
      },
      { opponent: { name: 'Dunlins' }, side: 'home', startAt: nextStart() }
    ])
    expect(answer.results.map(r => [r.index, r.result])).deep.equals([
      [0, 'created'],
      [1, 'error'],
      [2, 'created']
    ])
    const bad = answer.results[1] as {
      error: { code: string; message: string }
    }
    expect(bad.error.code).equals('invalid')
    expect(bad.error.message).includes('startAt')
    expect(answer.counts).deep.equals({
      created: 2,
      updated: 0,
      unchanged: 0,
      error: 1
    })
    expect(await gamesCount()).equals(count + 2)
  })

  it('leaves no stray team behind a failed row, and does not remember it', async function () {
    // No side: the row fails after its opponent was made, and rolls it back.
    const answer = await post([
      { opponent: { name: 'Ghosts' }, startAt: nextStart() },
      { opponent: { name: 'Ghosts' }, side: 'home', startAt: nextStart() }
    ])
    expect(answer.results.map(r => r.result)).deep.equals(['error', 'created'])
    const ghosts = await db!
      .selectFrom('teams')
      .select(['id'])
      .where('name', '=', 'Ghosts')
      .execute()
    expect(ghosts).lengthOf(1)
  })

  it('makes one game from two concurrent posts of one new id', async function () {
    const row = {
      opponent: { name: 'Racers' },
      side: 'home',
      startAt: nextStart(),
      externalId: { system: 'otherLeague', id: 'race-1' }
    }
    const [a, b] = await Promise.all([post([row]), post([row])])
    expect([a.results[0].result, b.results[0].result].sort()).deep.equals([
      'created',
      'unchanged'
    ])
    expect(idOf(a.results[0])).equals(idOf(b.results[0]))
  })

  it('requires initial host permission without adding a separate host-division consent', async function () {
    const beforeCount = await gamesCount()
    const rights: ScheduleRights = {
      siteAdmin: false,
      teamAdminIds: new Set(),
      divisionIds: new Set([summer])
    }
    const answer = await post(
      [
        {
          opponent: { name: 'Dunlins' },
          side: 'home',
          startAt: '2026-07-20T17:00:00Z'
        },
        {
          opponent: { name: 'Dunlins' },
          side: 'home',
          startAt: '2026-10-20T17:00:00Z',
          divisionId: fall
        }
      ],
      { rights }
    )
    expect(answer.results[0].result).equals('created')
    expect(answer.results[1]).includes({ index: 1, result: 'error' })
    expect(await gamesCount()).equals(beforeCount + 1)
    const permitted = await post(
      [
        {
          opponent: { name: 'Dunlins' },
          side: 'home',
          startAt: '2026-10-20T17:00:00Z',
          divisionId: fall
        }
      ],
      { rights: { ...rights, divisionIds: new Set([summer, fall]) } }
    )
    expect(permitted.results[0]).includes({
      index: 0,
      result: 'created',
      status: 'scheduled'
    })
    expect(await gamesCount()).equals(beforeCount + 2)
    expect(
      await db!
        .selectFrom('group_requests')
        .select('id')
        .where('kind', '=', 'game')
        .execute()
    ).length(0)
  })

  it('judges rights by team, then by division', function () {
    const rights: ScheduleRights = {
      siteAdmin: false,
      teamAdminIds: new Set(['t1']),
      divisionIds: new Set(['s1'])
    }
    expect(mayScheduleIn(rights, 't1', null)).equals(true)
    expect(mayScheduleIn(rights, 't2', 's1')).equals(true)
    expect(mayScheduleIn(rights, 't2', 's2')).equals(false)
    expect(mayScheduleIn(rights, 't2', null)).equals(false)
    expect(mayScheduleIn(SITE, 't2', null)).equals(true)
  })
})
