import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Client } from 'pg'

import { memoryStore } from '../../../app/scoring/scoringSource'
import { TeamStationClient } from '../../../common/api'
import { API_KEY_AREAS, type ApiKeyPermission } from '../../../common/apiKeys'
import { HttpError } from '../../../common/errors'
import { makeId } from '../../../common/ids'
import { NO_OVERRIDES } from '../../../common/scoreboard'
import type { ScoringAction } from '../../../common/scoring/actions'
import { recordOf } from '../../../common/scoring/gumbo'
import {
  importBodyOf,
  type ImportBodyV1,
  setupToV1,
  type SetupV1
} from '../../../common/scoring/importBody'
import { radarTargets } from '../../../common/scoring/radarSpeeds'
import {
  type EventStore,
  type SaveChange,
  ScoringSession,
  type SessionContext
} from '../../../common/scoring/session'
import { type GameSetup, POSITIONS } from '../../../common/scoring/state'
import { asGumboId, userIdOfGumbo } from '../../../common/userId'
import { mintUserId } from '../../../test/historicalUserIds'
import { insertFixtureUsers } from '../../../test/insertFixtureUsers'
import {
  addGame,
  addPerson,
  addTeam,
  type Person,
  scratchDatabase,
  situationActions
} from '../../../test/scoreboardKit'
import { USER_API_KEY_PREFIX } from '../../auth/sessions'
import { hashToken, makeToken } from '../../auth/tokens'
import type { Database } from '../../db/database'
import { storeLegacyGame } from '../../dev/legacyGame'
import { readPlays } from '../../events/postPlays'
import { refreshRadarSpeeds } from '../../events/radarSpeeds'
import { jsonBody } from '../../jsonBody'
import type { MediaContext } from '../../media/mediaContext'
import { withApiKeyCeiling } from '../../middleware/apiKeyCeiling'
import { spokenRequests, withActor } from '../../middleware/withAuth'
import { errorHandler } from '../../middleware/withErrors'
import { eventRoutes } from '../../routes/events'
import { startingContext } from '../../routes/lineups'
import { scoreboardRoutes } from '../../routes/scoreboard'
import { teamRoutes } from '../../routes/teams'
import { logScoreboard } from '../../scoreboard/scoreboardLog'
import type { ScoreboardStore } from '../../scoreboard/scoreboardStore'
import { GAME_CHANGES_CHANNEL } from '../../socket/gameChanges'
import { drain } from '../../statsBuilder/builder'
import { DATABASE_DEPS, importPlays } from './replay'
import { importRoutes } from './routes'

/**
 * Import API v1 against a real database and the server's own routes, behind
 * the middleware a request meets in the server (the actor, then the API key
 * ceiling): a game found or made by its source id, its people read, and its
 * plays replayed and written as TeamStation scored them.
 *
 * Two invented nines, each player a member of his team. The scorer owns the
 * home team; the stranger belongs to nothing. Every body is the situations
 * fixture (a top half with a run, then a bottom half to its third out),
 * scored in a session on a clock three days back.
 */

const FROM = { system: 'demo', eventId: 'event-1' }
/** Three days before the test, to the second: the source's moments. */
const START = Math.floor((Date.now() - 3 * 86_400_000) / 1000) * 1000
const timeOf = (i: number): string => new Date(START + i * 20_000).toISOString()

interface Answer {
  status: number
  body: Record<string, unknown>
}

describe('import API v1', function () {
  this.timeout(180_000)

  let db: Kysely<Database>
  let url = ''
  let drop: () => Promise<void>
  let server: Server
  let origin = ''
  let home = ''
  let away = ''
  /** The division both teams play in. */
  let division = ''
  let scorer: Person
  let stranger: Person
  /** The context a game of these teams opens with: rosters, fence. */
  let context: SessionContext
  let actions: ScoringAction[]
  /** The fixture scored in memory, as an import of it is sent. */
  let body: ImportBodyV1
  const players: Record<'away' | 'home', number[]> = { away: [], home: [] }
  const sides = (): { away: { id: string }; home: { id: string } } => ({
    away: { id: away },
    home: { id: home }
  })
  const userOf = (id: number): string => userIdOfGumbo(asGumboId(id))

  before(async function () {
    ;({ db, url, drop } = await scratchDatabase('import_v1'))
    home = await addTeam(db, 'Import Owls')
    away = await addTeam(db, 'Import Wrens')
    scorer = await addPerson(db, 'importer', { owns: home })
    stranger = await addPerson(db, 'stranger')
    // The division a game made through import v1 is scheduled in, on a node
    // whose organization is set up.
    await db
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: true })
      .onConflict(oc => oc.column('key').doUpdateSet({ value: true }))
      .execute()
    const year = new Date(START).getUTCFullYear()
    division = makeId('division')
    await db
      .insertInto('divisions')
      .values({
        id: division,
        name: `Import ${year}`,
        year,
        starts_on: `${year}-01-01`,
        ends_on: `${year}-12-31`
      })
      .execute()
    await db
      .insertInto('division_teams')
      .values({ division_id: division, team_id: home })
      .execute()
    // He runs the visitors too, so a game between them needs nobody else.
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: scorer.userId,
        team_id: away,
        role: 'owner',
        is_player: false
      })
      .execute()
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: scorer.userId,
        scope_type: 'division',
        scope_id: division,
        role: 'admin'
      })
      .execute()
    const taken = new Set<number>()
    for (const [side, teamId] of [
      ['away', away],
      ['home', home]
    ] as const)
      for (let i = 0; i < 9; i++) {
        const made = mintUserId(id => taken.has(id))
        taken.add(made.userId)
        await insertFixtureUsers(db, {
          id: userIdOfGumbo(made.userId),
          legacyId: made.legacyId,
          display_name: `${side === 'away' ? 'Wren' : 'Owl'} ${i + 1}`,
          first_name: side === 'away' ? 'Wren' : 'Owl',
          last_name: String(i + 1)
        })
        await db
          .insertInto('memberships')
          .values({
            id: makeId('membership'),
            user_id: userIdOfGumbo(made.userId),
            team_id: teamId,
            role: 'member',
            is_player: true,
            jersey: String(i + 1),
            positions: [POSITIONS[i]]
          })
          .execute()
        players[side].push(made.userId)
      }
    const template = await newGame()
    context = await startingContext(
      db,
      template,
      { home_team_id: home, away_team_id: away },
      () => false
    )
    actions = situationActions(context.setup)
    body = bodyOf(await scoredPlays(actions))

    const app = express()
    app.use(spokenRequests())
    app.use(withActor(db))
    app.use(withApiKeyCeiling())
    app.use(jsonBody)
    app.use('/api/v1', eventRoutes(db))
    app.use('/api/v1', teamRoutes(db, Object.create(null) as MediaContext))
    app.use(
      '/api/v1',
      scoreboardRoutes(db, Object.create(null) as ScoreboardStore)
    )
    app.use('/api/import/v1', importRoutes(db))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  after(async function () {
    server?.closeAllConnections()
    server?.close()
    await drop?.()
  })

  async function newGame(status?: 'final'): Promise<string> {
    return await addGame(db, {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date(START),
      ...(status == null ? {} : { status })
    })
  }

  async function call(
    method: string,
    path: string,
    sent?: unknown,
    token: string = scorer.token
  ): Promise<Answer> {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(sent === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(sent === undefined ? {} : { body: JSON.stringify(sent) })
    })
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>)
    }
  }

  const plays = async (
    gameId: string,
    sent: unknown,
    options: { method?: 'PUT' | 'POST'; dryRun?: boolean } = {}
  ): Promise<Answer> =>
    await call(
      options.method ?? 'PUT',
      `/api/import/v1/games/${gameId}/plays${options.dryRun === true ? '?dryRun=1' : ''}`,
      sent
    )

  /** `actions` scored through a session on the source's clock, in memory. */
  async function scoredPlays(
    scored: readonly ScoringAction[],
    setup: GameSetup = context.setup
  ): Promise<unknown[]> {
    let clock = new Date(timeOf(0))
    const session = await ScoringSession.open(
      memoryStore(),
      'gam_memory',
      { ...context, gamePk: 'gam_memory', setup },
      { now: () => clock, setTimer: () => null, clearTimer: () => undefined }
    )
    try {
      scored.forEach((action, i) => {
        clock = new Date(timeOf(i))
        const problems = session.apply(action, { time: timeOf(i) }).problems
        if (problems.length > 0) throw new Error(JSON.stringify(problems))
      })
      const picture = session.picture()
      return [
        ...picture.plays.values(),
        ...(picture.current == null ? [] : [picture.current])
      ]
    } finally {
      session.close()
    }
  }

  const bodyOf = (
    scored: readonly unknown[],
    userIdOf: (id: number) => string = userOf,
    from = FROM
  ): ImportBodyV1 => importBodyOf(scored, userIdOf, from, sides())

  /** The game's stored plays, as a test compares them. */
  const rows = async (
    gameId: string
  ): Promise<Array<{ atBatIndex: number; gumbo: unknown; startTime: Date }>> =>
    (
      await db
        .selectFrom('events')
        .select(['atBatIndex', 'gumbo', 'startTime'])
        .where('gameId', '=', gameId)
        .orderBy('atBatIndex')
        .execute()
    ).map(row => ({
      atBatIndex: row.atBatIndex,
      gumbo: row.gumbo,
      startTime: row.startTime!
    }))

  const gameRow = async (
    gameId: string
  ): Promise<{
    status: string
    scoringOwner: string | null
    away_score: number | null
    home_score: number | null
    linescore: unknown
    currentPlay: unknown
    scoring_mutation: unknown
    imported_from: unknown
  }> =>
    await db
      .selectFrom('games')
      .select([
        'status',
        'scoringOwner',
        'away_score',
        'home_score',
        'linescore',
        'currentPlay',
        'scoring_mutation',
        'imported_from'
      ])
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()

  /** Everything any write could change of a game: its row and its plays. */
  const everything = async (gameId: string): Promise<unknown> => ({
    game: await db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow(),
    events: await db
      .selectFrom('events')
      .selectAll()
      .where('gameId', '=', gameId)
      .orderBy('atBatIndex')
      .execute()
  })

  /**
   * A value of one game, comparable with another's: its game id named
   * alike, and without the opaque tag identities, which each write mints.
   */
  const comparable = (value: unknown, gameId: string): unknown =>
    JSON.parse(
      JSON.stringify(value, (key, item: unknown) =>
        key === 'tagTargets' ? undefined : item
      )
        .split(gameId)
        .join('<game>')
    )

  /** A new game the body is `PUT` into, and that game. */
  const imported = async (sent: ImportBodyV1 = body): Promise<string> => {
    const gameId = await newGame()
    const answer = await plays(gameId, sent)
    expect(answer.status, JSON.stringify(answer.body)).equals(200)
    return gameId
  }

  /** A scorer's session on the game as the app opens it, through the routes. */
  const client = (): TeamStationClient =>
    new TeamStationClient({
      baseUrl: `${origin}/api/v1`,
      token: scorer.token
    })
  const appSession = async (
    gameId: string,
    store?: EventStore,
    now: () => Date = () => new Date()
  ): Promise<ScoringSession> => {
    const app = client()
    return await ScoringSession.open(
      store ?? {
        load: async id => await app.gameEvents(id),
        save: async (id, change) => await app.saveGameEvents(id, change)
      },
      gameId,
      { ...context, gamePk: gameId },
      { now, setTimer: () => null, clearTimer: () => undefined }
    )
  }

  /** The `playEdits` notices the game socket is told while `act` runs. */
  async function noticesDuring<T>(
    gameId: string,
    act: () => Promise<T>
  ): Promise<{ result: T; notices: Array<Record<string, unknown>> }> {
    const listener = new Client({ connectionString: url })
    await listener.connect()
    const notices: Array<Record<string, unknown>> = []
    listener.on('notification', message => {
      const payload = JSON.parse(message.payload ?? 'null') as Record<
        string,
        unknown
      > | null
      if (payload?.game === gameId && payload.kind === 'playEdits')
        notices.push(payload)
    })
    try {
      await listener.query(`listen ${GAME_CHANGES_CHANNEL}`)
      const result = await act()
      // A round trip after the commit: its notices have arrived.
      await listener.query('select 1')
      return { result, notices }
    } finally {
      await listener.end()
    }
  }

  it('writes a game created, its people mapped and its plays PUT exactly as the same actions scored live in the app', async function () {
    // Scored live: the app's session saving each action through the app's
    // route, on the same clock.
    const liveId = await newGame()
    let clock = new Date(timeOf(0))
    const live = await appSession(liveId, undefined, () => clock)
    let scored: unknown[]
    try {
      for (const [i, action] of actions.entries()) {
        clock = new Date(timeOf(i))
        expect(live.apply(action, { time: timeOf(i) }).problems).deep.equals([])
        await live.flush()
        expect(live.problem).equals(null)
      }
      const picture = live.picture()
      scored = [
        ...picture.plays.values(),
        ...(picture.current == null ? [] : [picture.current])
      ]
    } finally {
      live.close()
    }

    // Imported: the game made by its source id, its people read by team,
    // and the same plays sent with each player mapped to his account.
    const made = await call('POST', '/api/import/v1/games', {
      homeTeamId: home,
      awayTeamId: away,
      // Not the moment of the game scored in the app: that one is there.
      startAt: new Date(START + 1000).toISOString(),
      divisionId: division,
      externalId: { system: 'demo', kind: 'event', id: 'parity-1' }
    })
    expect(made.status, JSON.stringify(made.body)).equals(201)
    const importId = (made.body.game as { id: string }).id
    // Scheduled through the API, the imported game is in the home team's
    // division, whose stats its box score's lines count in; the game scored
    // live is put in it too, so the two differ only in their provenance.
    const { division_id: divisionId } = await db
      .selectFrom('games')
      .select('division_id')
      .where('id', '=', importId)
      .executeTakeFirstOrThrow()
    expect(divisionId).not.equals(null)
    await db
      .updateTable('games')
      .set({ division_id: divisionId })
      .where('id', '=', liveId)
      .execute()
    const people = new Map<string, string>()
    for (const teamId of [away, home]) {
      const read = await call('GET', `/api/import/v1/teams/${teamId}/people`)
      expect(read.status).equals(200)
      for (const person of read.body.people as Array<{
        userId: string
        jersey: string
      }>)
        people.set(`${teamId}#${person.jersey}`, person.userId)
    }
    const mapped = (id: number): string => {
      const player = context.setup.players[id]
      const userId = people.get(`${player.teamId}#${player.jersey}`)
      if (userId == null) throw new Error(`Nobody plays as ${id}`)
      return userId
    }
    const sent = bodyOf(scored, mapped, {
      system: 'demo',
      eventId: 'parity-1'
    })
    const put = await plays(importId, sent)
    expect(put.status, JSON.stringify(put.body)).equals(200)
    expect(put.body.plays).length(sent.plays.length)

    // The events, their records among them, alike.
    const events = async (gameId: string): Promise<unknown> =>
      comparable(
        await db
          .selectFrom('events')
          .select([
            'atBatIndex',
            'gumbo',
            'startTime',
            'endTime',
            'source',
            'battingTeamId',
            'eventType',
            'isScoringPlay',
            'inning',
            'halfInning',
            'rbi',
            'awayScore',
            'homeScore',
            'hidden',
            'creditsLookedAt'
          ])
          .where('gameId', '=', gameId)
          .orderBy('atBatIndex')
          .execute(),
        gameId
      )
    // A live post marks the half's outs on the last play it sends, so the
    // app's play-by-play posts leave them on plays that did not end a half;
    // the import's one post marks only each half's last. That is the
    // posting, not the game: the halves are compared through the line score.
    const withoutHalfOuts = (value: unknown): unknown =>
      JSON.parse(
        JSON.stringify(value, (key, item: unknown) =>
          key === 'halfOuts' ? undefined : item
        )
      )
    const importedEvents = withoutHalfOuts(await events(importId))
    expect(importedEvents).deep.equals(withoutHalfOuts(await events(liveId)))
    expect(importedEvents).length.above(5)
    const records = async (gameId: string): Promise<unknown> =>
      comparable(
        (await readPlays(db, gameId)).map(row => recordOf(row.gumbo, sides())),
        gameId
      )
    expect(await records(importId)).deep.equals(await records(liveId))
    expect(
      ((await records(importId)) as unknown[]).every(record => record != null)
    ).equals(true)

    // Their credits, as `eventCredits` holds them.
    const credits = async (gameId: string): Promise<unknown> =>
      await db
        .selectFrom('eventCredits as c')
        .innerJoin('events as e', 'e.id', 'c.eventId')
        .select([
          'e.atBatIndex',
          'c.eventType',
          'c.teamId',
          'c.creditGumboId',
          'c.role',
          'c.position',
          'c.head',
          'c.suffix',
          'c.assists',
          'c.assistWord',
          'c.typedName',
          'c.positionShown'
        ])
        .where('e.gameId', '=', gameId)
        .orderBy('e.atBatIndex')
        .orderBy('c.eventType')
        .orderBy('c.creditGumboId')
        .execute()
    expect(await credits(importId)).deep.equals(await credits(liveId))
    expect(await credits(importId)).length.above(0)

    // The game: its owner, score, line score and at-bat in progress.
    const game = async (gameId: string): Promise<unknown> => {
      const row = await gameRow(gameId)
      return comparable(
        {
          status: row.status,
          scoringOwner: row.scoringOwner,
          away_score: row.away_score,
          home_score: row.home_score,
          linescore: row.linescore,
          currentPlay: row.currentPlay
        },
        gameId
      )
    }
    expect(await game(importId)).deep.equals(await game(liveId))
    expect((await gameRow(importId)).scoringOwner).equals('teamstation')

    // The stats the builder makes of each, and the box score read from them.
    await drain(db, () => new Date(Date.now() + 3_600_000))
    const stats = async (gameId: string): Promise<unknown> =>
      (
        await db
          .selectFrom('game_player_stats')
          .selectAll()
          .where('game_id', '=', gameId)
          .execute()
      )
        .map(({ id: _id, game_id: _game, computed_at: _at, ...row }) => row)
        .sort((a, b) =>
          `${a.team_id}#${a.gumbo_id}`.localeCompare(
            `${b.team_id}#${b.gumbo_id}`
          )
        )
    expect(await stats(importId)).deep.equals(await stats(liveId))
    expect(await stats(importId)).length.above(0)
    const box = async (gameId: string): Promise<unknown> => {
      const read = await call('GET', `/api/v1/games/${gameId}/box-score`)
      expect(read.status).equals(200)
      // When each build ran is the builder's, not the game's.
      const { builtAt: _builtAt, ...built } = read.body.stats as Record<
        string,
        unknown
      >
      return comparable({ ...read.body, stats: built }, gameId)
    }
    expect(await box(importId)).deep.equals(await box(liveId))
    expect(await box(importId)).to.have.nested.property('stats.status', 'built')

    // Only the provenance differs.
    const provenance = (await gameRow(importId)).imported_from as Record<
      string,
      unknown
    >
    expect(provenance).to.include({
      system: 'demo',
      eventId: 'parity-1',
      plays: (await rows(importId)).length
    })
    expect(provenance.writtenAt).to.be.a('string')
    expect((await gameRow(liveId)).imported_from).equals(null)
  })

  it('writes nothing on a dry run, then stores exactly the states the dry run answered', async function () {
    const gameId = await newGame()
    const before = await everything(gameId)
    const dry = await plays(gameId, body, { dryRun: true })
    expect(dry.status, JSON.stringify(dry.body)).equals(200)
    expect(dry.body.dryRun).equals(true)
    expect(dry.body).not.to.have.property('removed')
    expect(await everything(gameId)).deep.equals(before)

    const wet = await plays(gameId, body)
    expect(wet.status).equals(200)
    expect(wet.body.dryRun).equals(false)
    expect(wet.body.plays).deep.equals(dry.body.plays)
    // Each stored play's score is the state answered after it, and the game
    // is left at the last one.
    const states = dry.body.plays as Array<{
      index: number
      awayScore: number
      homeScore: number
    }>
    const stored = await rows(gameId)
    expect(stored.length).above(0)
    for (const row of stored) {
      const state = states.find(each => each.index === row.atBatIndex)!
      const result = (
        row.gumbo as { result: { awayScore: number; homeScore: number } }
      ).result
      expect(
        { awayScore: result.awayScore, homeScore: result.homeScore },
        `play ${row.atBatIndex}`
      ).deep.equals({ awayScore: state.awayScore, homeScore: state.homeScore })
    }
    const game = await gameRow(gameId)
    expect({ away: game.away_score, home: game.home_score }).deep.equals({
      away: states.at(-1)!.awayScore,
      home: states.at(-1)!.homeScore
    })
  })

  it('finds or makes a game by its id in the source app, through external_ids', async function () {
    // At an hour of its own: these teams have one game at a time.
    const externalId = { system: 'demo', kind: 'event', id: 'found-1' }
    const create = {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date(START + 3_600_000).toISOString(),
      divisionId: division,
      externalId
    }
    const made = await call('POST', '/api/import/v1/games', create)
    expect(made.status, JSON.stringify(made.body)).equals(201)
    expect(made.body.result).equals('created')
    const gameId = (made.body.game as { id: string }).id
    // Made again, it is the same game.
    const again = await call('POST', '/api/import/v1/games', create)
    expect(again.status).equals(200)
    expect((again.body.game as { id: string }).id).equals(gameId)
    const held = await db
      .selectFrom('external_ids')
      .select(['entity_type', 'entity_id'])
      .where('system', '=', 'demo')
      .where('kind', '=', 'event')
      .where('external_id', '=', 'found-1')
      .execute()
    expect(held).deep.equals([{ entity_type: 'game', entity_id: gameId }])

    const query = (id: string, kind = 'event'): string =>
      `/api/import/v1/games?externalSystem=demo&externalKind=${kind}&externalId=${id}`
    const found = await call('GET', query('found-1'))
    expect(found.status).equals(200)
    expect(found.body.games).deep.equals([
      {
        id: gameId,
        homeTeamId: home,
        awayTeamId: away,
        startAt: new Date(START + 3_600_000).toISOString(),
        venue: null,
        status: 'scheduled',
        importedFrom: null,
        changedSinceImport: false
      }
    ])
    expect((await call('GET', query('found-2'))).body.games).deep.equals([])
    expect(
      (await call('GET', query('found-1', 'other'))).body.games
    ).deep.equals([])
    // Somebody who may not score it does not find it.
    expect(
      (await call('GET', query('found-1'), undefined, stranger.token)).body
        .games
    ).deep.equals([])
    expect(
      (await call('GET', '/api/import/v1/games?externalSystem=demo')).status
    ).equals(400)
  })

  it('replaces the plays of a final game and leaves it final, and refuses an append to one', async function () {
    const gameId = await newGame('final')
    const put = await plays(gameId, body)
    expect(put.status, JSON.stringify(put.body)).equals(200)
    expect((await gameRow(gameId)).status).equals('final')
    const replaced = await rows(gameId)
    expect(replaced.length).above(0)
    expect(replaced.map(row => row.atBatIndex)).deep.equals(
      (await rows(await imported())).map(row => row.atBatIndex)
    )
    const before = await everything(gameId)
    const appended = await plays(
      gameId,
      { importedFrom: FROM, plays: body.plays.slice(-1) },
      { method: 'POST' }
    )
    expect(appended.status).equals(409)
    expect(appended.body.message).equals('This game is final')
    expect(await everything(gameId)).deep.equals(before)
  })

  it('answers a refused action 422 with its play, action and code, and writes nothing', async function () {
    const gameId = await imported()
    const before = await everything(gameId)
    const refused = structuredClone(body)
    // A runner who is none of this game's people.
    refused.plays[1].actions.splice(1, 0, {
      type: 'runnerMovement',
      runner: { userId: stranger.userId },
      to: '2B'
    })
    refused.plays[1].actionTimes.splice(1, 0, refused.plays[1].actionTimes[0])
    const answer = await plays(gameId, refused)
    expect(answer.status).equals(422)
    expect(answer.body).to.include({
      play: 1,
      action: 1,
      code: 'unknownPlayer'
    })
    expect(answer.body.message).to.be.a('string')
    // And one the session itself refuses: a play closed before anything
    // happened in it.
    const illegal = structuredClone(body)
    illegal.plays[0].actions.splice(1, 0, {
      type: 'gameFlow',
      kind: 'closePlay'
    })
    illegal.plays[0].actionTimes.splice(1, 0, illegal.plays[0].actionTimes[0])
    const second = await plays(gameId, illegal)
    expect(second.status).equals(422)
    expect(second.body).to.include({ play: 0, action: 1 })
    expect(['notNow', 'illegal']).includes(second.body.code)
    expect(await everything(gameId)).deep.equals(before)
  })

  it('appends plays to a live game with POST', async function () {
    const whole = await imported()
    const split = Math.floor(body.plays.length / 2)
    const gameId = await newGame()
    const first = await plays(gameId, {
      ...body,
      plays: body.plays.slice(0, split)
    })
    expect(first.status, JSON.stringify(first.body)).equals(200)
    const second = await plays(
      gameId,
      { ...body, plays: body.plays.slice(split) },
      { method: 'POST' }
    )
    expect(second.status, JSON.stringify(second.body)).equals(200)
    expect(second.body.dryRun).equals(false)
    expect(
      (second.body.plays as Array<{ index: number }>).map(play => play.index)
    ).deep.equals(body.plays.slice(split).map(play => play.index))
    // The game holds what the whole body PUT at once holds.
    const plain = async (gameId: string): Promise<unknown> =>
      comparable(
        (await rows(gameId)).map(row => ({
          atBatIndex: row.atBatIndex,
          record: recordOf(row.gumbo, sides())
        })),
        gameId
      )
    expect(await plain(gameId)).deep.equals(await plain(whole))
    const [appended, once] = [await gameRow(gameId), await gameRow(whole)]
    expect(
      comparable(
        {
          linescore: appended.linescore,
          away: appended.away_score,
          home: appended.home_score
        },
        gameId
      )
    ).deep.equals(
      comparable(
        {
          linescore: once.linescore,
          away: once.away_score,
          home: once.home_score
        },
        whole
      )
    )
    expect(appended.imported_from).to.include({
      plays: (await rows(gameId)).length
    })
  })

  it("ends an append a coach's pitch overtook with the stale 409 after its one post, and leaves the game as the coach left it", async function () {
    const split = Math.floor(body.plays.length / 2)
    const gameId = await newGame()
    const first = await plays(gameId, {
      ...body,
      plays: body.plays.slice(0, split)
    })
    expect(first.status, JSON.stringify(first.body)).equals(200)
    let posts = 0
    let coached: unknown
    const refused = await importPlays(
      db,
      gameId,
      { ...body, plays: body.plays.slice(split) },
      { mode: 'append', userId: scorer.userId },
      {
        ...DATABASE_DEPS,
        post: (async (...args: Parameters<typeof DATABASE_DEPS.post>) => {
          posts += 1
          // Past a handful, the append would post on the base it read
          // until the process ends.
          if (posts > 5)
            throw new Error('The append kept posting on the base it read')
          if (posts === 1) {
            // Between the append's read and its post, the coach scores a
            // pitch in the app on the game it is importing.
            const coach = await appSession(gameId)
            try {
              expect(
                coach.apply({ type: 'pitch', call: 'B' }).problems
              ).deep.equals([])
              await coach.flush()
              expect(coach.problem).equals(null)
            } finally {
              coach.close()
            }
            coached = await everything(gameId)
          }
          return await DATABASE_DEPS.post(...args)
        }) as never
      }
    ).then(
      () => undefined,
      (error: unknown) => error
    )
    expect(refused, String(refused)).instanceOf(HttpError)
    expect((refused as HttpError).code).equals('conflict')
    expect((refused as HttpError).details).deep.equals({ stale: true })
    expect(posts).equals(1)
    expect(await everything(gameId)).deep.equals(coached)
  })

  it('appends to a game PUT from a body whose plays each end in their own close', async function () {
    const isClose = (action: Record<string, unknown> | undefined): boolean =>
      action?.type === 'gameFlow' && action.kind === 'closePlay'
    // Each close moved from the start of the next play to the end of the
    // one it closes, as a converter that ends each turn at bat writes it.
    const ending: ImportBodyV1 = {
      ...body,
      plays: body.plays.map((play, k) => {
        const actions = [...play.actions]
        const actionTimes = [...play.actionTimes]
        if (k > 0 && isClose(actions[0])) {
          actions.shift()
          actionTimes.shift()
        }
        const next = body.plays[k + 1]
        if (next != null && isClose(next.actions[0])) {
          actions.push(next.actions[0])
          actionTimes.push(next.actionTimes[0])
        }
        return { ...play, actions, actionTimes }
      })
    }
    const split = Math.floor(ending.plays.length / 2)
    expect(isClose(ending.plays[split - 1].actions.at(-1))).equals(true)
    const whole = await imported(ending)
    const gameId = await newGame()
    const first = await plays(gameId, {
      ...ending,
      plays: ending.plays.slice(0, split)
    })
    expect(first.status, JSON.stringify(first.body)).equals(200)
    // The game holds the plays sent, and an at-bat in progress whose record
    // is only the last one's close: the next play is the one after them.
    expect((await rows(gameId)).length).equals(split)
    const second = await plays(
      gameId,
      { ...ending, plays: ending.plays.slice(split) },
      { method: 'POST' }
    )
    expect(second.status, JSON.stringify(second.body)).equals(200)
    const indexes = async (id: string): Promise<number[]> =>
      (await rows(id)).map(row => row.atBatIndex)
    expect(await indexes(gameId)).deep.equals(await indexes(whole))
    const [appended, once] = [await gameRow(gameId), await gameRow(whole)]
    expect([appended.away_score, appended.home_score]).deep.equals([
      once.away_score,
      once.home_score
    ])
  })

  it('appends after a play sent ending in its close and a half ended by hand', async function () {
    const isFlow = (
      action: Record<string, unknown> | undefined,
      kind: string
    ): boolean => action?.type === 'gameFlow' && action.kind === kind
    // The top of the 1st ended by hand after its second play (a run-limit
    // half), its third batter's at-bat kept: the bottom half follows.
    expect(actions[6]).deep.equals({ type: 'gameFlow', kind: 'closePlay' })
    expect(actions[19]).deep.equals({ type: 'pitch', call: 'C' })
    const sent = bodyOf(
      await scoredPlays([
        ...actions.slice(0, 7),
        { type: 'gameFlow', kind: 'endHalf', keepAtBat: true },
        ...actions.slice(19)
      ])
    )
    // A play's leading close, and the end of the half after it, moved to the
    // end of the play before: GameChanger's converter writes a half its
    // scorer ended before a ball in play had its result that way.
    const leading = (
      play: ImportBodyV1['plays'][number] | undefined
    ): number =>
      play == null || !isFlow(play.actions[0], 'closePlay')
        ? 0
        : isFlow(play.actions[1], 'endHalf')
          ? 2
          : 1
    const ending: ImportBodyV1 = {
      ...sent,
      plays: sent.plays.map((play, k) => {
        const own = k === 0 ? 0 : leading(play)
        const next = sent.plays[k + 1]
        const taken = leading(next)
        return {
          ...play,
          actions: [
            ...play.actions.slice(own),
            ...(next?.actions.slice(0, taken) ?? [])
          ],
          actionTimes: [
            ...play.actionTimes.slice(own),
            ...(next?.actionTimes.slice(0, taken) ?? [])
          ]
        }
      })
    }
    const split =
      ending.plays.findIndex(play => isFlow(play.actions.at(-1), 'endHalf')) + 1
    expect(split).equals(2)
    expect(isFlow(ending.plays[split - 1].actions.at(-2), 'closePlay')).equals(
      true
    )
    const whole = await imported(ending)
    const gameId = await newGame()
    const first = await plays(gameId, {
      ...ending,
      plays: ending.plays.slice(0, split)
    })
    expect(first.status, JSON.stringify(first.body)).equals(200)
    // The at-bat in progress holds the close and the end of the half, which
    // complete no play: the next play is the one after those sent.
    expect((await rows(gameId)).length).equals(split)
    const second = await plays(
      gameId,
      { ...ending, plays: ending.plays.slice(split) },
      { method: 'POST' }
    )
    expect(second.status, JSON.stringify(second.body)).equals(200)
    const indexes = async (id: string): Promise<number[]> =>
      (await rows(id)).map(row => row.atBatIndex)
    expect(await indexes(gameId)).deep.equals(await indexes(whole))
    const [appended, once] = [await gameRow(gameId), await gameRow(whole)]
    expect([appended.away_score, appended.home_score]).deep.equals([
      once.away_score,
      once.home_score
    ])
  })

  /** Record-less plays as the importer stored them, naming every player. */
  const legacyBody = (indexes: readonly number[]): Record<string, unknown> => ({
    mode: 'replace',
    source: { system: 'gameChanger' },
    plays: indexes.map((atBatIndex, k) => ({
      about: {
        atBatIndex,
        inning: 1 + Math.floor(k / 3),
        halfInning: 'top',
        startTime: timeOf(k)
      },
      result: { eventType: 'single', awayScore: 0, homeScore: 0 },
      count: { outs: 0 },
      matchup: {
        batter: { id: players.away[k % 9] },
        pitcher: { id: players.home[k % 9] }
      }
    }))
  })

  it('replays a PUT into an empty game and into a legacy game from its roster action, never from the stored plays', async function () {
    // Lineups the game's own would not give: the away order turned round.
    const setup = structuredClone(context.setup)
    setup.sides.away.battingOrder.reverse()
    // Plate appearances that name nobody, so any order can bat them: a
    // strikeout, a walk and a strikeout.
    const strikeout: ScoringAction[] = [
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'S' },
      { type: 'pitch', call: 'S' },
      { type: 'gameFlow', kind: 'closePlay' }
    ]
    const walk: ScoringAction[] = [
      ...Array.from({ length: 4 }, (): ScoringAction => ({
        type: 'pitch',
        call: 'B'
      })),
      { type: 'gameFlow', kind: 'closePlay' }
    ]
    const turned = bodyOf(
      await scoredPlays([...strikeout, ...walk, ...strikeout], setup)
    )
    const made = await call('POST', '/api/import/v1/games', {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date(START + 2 * 3_600_000).toISOString(),
      divisionId: division,
      externalId: { system: 'demo', kind: 'event', id: 'empty-1' }
    })
    const empty = (made.body.game as { id: string }).id
    const legacy = await newGame()
    await storeLegacyGame(db, legacy, legacyBody([0, 1, 2, 3, 4, 5, 6, 7, 8]))
    for (const gameId of [empty, legacy]) {
      const answer = await plays(gameId, turned)
      expect(answer.status, JSON.stringify(answer.body)).equals(200)
      const [first] = await rows(gameId)
      const record = recordOf(first.gumbo, sides())!
      // Its players in any order: a setup keys them by id.
      const byUser = (setup: unknown): unknown => {
        const held = setup as SetupV1
        return {
          ...held,
          players: [...held.players].sort((a, b) =>
            a.player.userId.localeCompare(b.player.userId)
          )
        }
      }
      expect(
        byUser(setupToV1(record.setupBefore, id => ({ userId: userOf(id) })))
      ).deep.equals(byUser(turned.plays[0].actions[0].setup))
      expect(
        (first.gumbo as { matchup: { batter: { id: number } } }).matchup.batter
          .id
      ).equals(setup.sides.away.battingOrder[0])
      expect(setup.sides.away.battingOrder[0]).not.equals(
        context.setup.sides.away.battingOrder[0]
      )
    }
  })

  it('leaves none of a legacy game’s plays past the body’s end, and names each as removed to the game’s viewers', async function () {
    const empty = await imported()
    const after = await rows(empty)
    const end = Math.max(...body.plays.map(play => play.index))
    // More legacy plays than the body has, the last ones at gapped indexes.
    const indexes = [
      ...Array.from({ length: end + 1 }, (_, i) => i),
      end + 2,
      end + 5,
      end + 9
    ]
    const gameId = await newGame()
    await storeLegacyGame(db, gameId, legacyBody(indexes))
    expect((await rows(gameId)).map(row => row.atBatIndex)).deep.equals(indexes)

    const { result: answer, notices } = await noticesDuring(
      gameId,
      async () => await plays(gameId, body)
    )
    expect(answer.status, JSON.stringify(answer.body)).equals(200)
    // The stored plays and the at-bat in progress are the body's alone.
    const stored = await rows(gameId)
    const plain = (held: typeof stored, id: string): unknown =>
      comparable(
        held.map(row => ({ atBatIndex: row.atBatIndex, gumbo: row.gumbo })),
        id
      )
    expect(plain(stored, gameId)).deep.equals(plain(after, empty))
    const [game, alone] = [await gameRow(gameId), await gameRow(empty)]
    expect(comparable(game.currentPlay, gameId)).deep.equals(
      comparable(alone.currentPlay, empty)
    )
    expect({
      linescore: game.linescore,
      away: game.away_score,
      home: game.home_score
    }).deep.equals({
      linescore: alone.linescore,
      away: alone.away_score,
      home: alone.home_score
    })
    // Every legacy index the body does not hold is answered and told removed.
    const held = new Set(stored.map(row => row.atBatIndex))
    const gone = indexes.filter(index => !held.has(index))
    for (const index of indexes.filter(index => index > end))
      expect(gone).includes(index)
    expect(answer.body.removed).deep.equals(gone)
    expect(notices).length(1)
    expect(notices[0].removed).deep.equals(gone)
  })

  it('keeps the source’s moments: no playback times, each play timed by its own actions, and the board stepping at them', async function () {
    const gameId = await imported()
    const times = body.plays.map((play, i) =>
      i === 0 ? play.actionTimes.slice(1) : play.actionTimes
    )
    const stored = await rows(gameId)
    expect(stored.length).above(0)
    for (const row of stored) {
      const i = row.atBatIndex
      const gumbo = row.gumbo as {
        teamStation: object
        about: { startTime: string; endTime: string }
      }
      const record = recordOf(gumbo, sides())!
      expect(record.actionTimes, `play ${i}`).deep.equals(times[i])
      expect(record).not.to.have.property('playbackTimes')
      expect(gumbo.teamStation).not.to.have.property('playbackTimes')
      // A play starts at its first action and ends at the one that closed
      // it, the next record's first.
      expect(gumbo.about.startTime, `play ${i}`).equals(times[i][0])
      expect(row.startTime.toISOString()).equals(times[i][0])
      expect(gumbo.about.endTime, `play ${i}`).equals(times[i + 1][0])
    }
    const current = (await gameRow(gameId)).currentPlay as {
      about: { atBatIndex: number; startTime: string }
    }
    expect(current.about.startTime).equals(times[current.about.atBatIndex][0])

    const board = await call(
      'GET',
      `/api/v1/games/${gameId}/scoreboard-timeline`
    )
    expect(board.status).equals(200)
    const steps = board.body.steps as Array<{ at: number }>
    expect(steps.length).above(1)
    const moments = new Set(times.flat().map(time => Date.parse(time)))
    for (const step of steps)
      expect(moments.has(step.at), String(step.at)).equals(true)
    expect(Math.max(...steps.map(step => step.at))).below(
      Date.now() - 2 * 86_400_000
    )
  })

  it('replaces a first PUT with a second, while a live post on the scoring read before the second is superseded and writes nothing', async function () {
    const gameId = await imported()
    const stale = await client().gameEvents(gameId)
    // The second body: the same game with its last plate appearance taken
    // off.
    const shorter = bodyOf(await scoredPlays(actions.slice(0, -4)))
    const second = await plays(gameId, shorter)
    expect(second.status, JSON.stringify(second.body)).equals(200)
    expect(second.body).not.to.have.property('superseded')
    const alone = await imported(shorter)
    const plain = async (id: string): Promise<unknown> => {
      const game = await gameRow(id)
      return comparable(
        {
          plays: (await rows(id)).map(row => ({
            atBatIndex: row.atBatIndex,
            gumbo: row.gumbo
          })),
          currentPlay: game.currentPlay
        },
        id
      )
    }
    expect(await plain(gameId)).deep.equals(await plain(alone))

    // A device that read the game before the second PUT scores a pitch on
    // what it read.
    let change: SaveChange | undefined
    const device = await appSession(gameId, {
      load: async () => stale,
      save: async (_id, made) => {
        change ??= made
        throw new Error('held for the test')
      }
    })
    try {
      device.apply({ type: 'pitch', call: 'B' })
      await device.flush().catch(() => undefined)
    } finally {
      device.close()
    }
    expect(change?.scoringMutation).not.equals(undefined)
    const before = await everything(gameId)
    const answer = await client().saveGameEvents(gameId, change!)
    expect(answer.superseded).equals(true)
    expect(await everything(gameId)).deep.equals(before)
  })

  it('answers changedSinceImport false after a PUT, and true once a scorer corrects a play or undoes one', async function () {
    const made = await call('POST', '/api/import/v1/games', {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date(START + 3 * 3_600_000).toISOString(),
      divisionId: division,
      externalId: { system: 'demo', kind: 'event', id: 'changed-1' }
    })
    const gameId = (made.body.game as { id: string }).id
    const changed = async (): Promise<boolean> => {
      const found = await call(
        'GET',
        '/api/import/v1/games?externalSystem=demo&externalKind=event&externalId=changed-1'
      )
      const [game] = found.body.games as Array<{
        changedSinceImport: boolean
        importedFrom: unknown
      }>
      expect(game.importedFrom).to.include(FROM)
      return game.changedSinceImport
    }
    expect((await plays(gameId, body)).status).equals(200)
    expect(await changed()).equals(false)

    // A correction: an earlier called strike made a swinging one.
    const correcting = await appSession(gameId)
    try {
      const log = [...correcting.actions]
      const at = log.findIndex(
        action => action.type === 'pitch' && action.call === 'C'
      )
      log[at] = { type: 'pitch', call: 'S' }
      expect(correcting.sync(log)).deep.equals([])
      await correcting.flush()
      expect(correcting.problem).equals(null)
    } finally {
      correcting.close()
    }
    expect(await changed()).equals(true)

    // Imported again, it is the import's; then a scorer undoes a play.
    expect((await plays(gameId, body)).status).equals(200)
    expect(await changed()).equals(false)
    // The last plate appearance taken back whole: its close, then each of
    // its pitches, until the at-bat it reopened holds none of its own.
    const undoing = await appSession(gameId)
    try {
      const completed = undoing.state.liveData.plays.allPlays.length
      for (
        let undone = 0;
        undone < 10 &&
        (undoing.atBatOpen ||
          undoing.state.liveData.plays.allPlays.length >= completed);
        undone++
      )
        expect(undoing.undo().problems).deep.equals([])
      expect(undoing.atBatOpen).equals(false)
      expect(undoing.state.liveData.plays.allPlays.length).equals(completed - 1)
      await undoing.flush()
      expect(undoing.problem).equals(null)
    } finally {
      undoing.close()
    }
    expect(await changed()).equals(true)
  })

  it('answers changedSinceImport true once a scorer adds a pitch to the at-bat in progress, its stored plays untouched', async function () {
    const made = await call('POST', '/api/import/v1/games', {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date(START + 4 * 3_600_000).toISOString(),
      divisionId: division,
      externalId: { system: 'demo', kind: 'event', id: 'changed-open' }
    })
    const gameId = (made.body.game as { id: string }).id
    const changed = async (): Promise<boolean> => {
      const found = await call(
        'GET',
        '/api/import/v1/games?externalSystem=demo&externalKind=event&externalId=changed-open'
      )
      const [game] = found.body.games as Array<{ changedSinceImport: boolean }>
      return game.changedSinceImport
    }
    expect((await plays(gameId, body)).status).equals(200)
    expect(await changed()).equals(false)
    const stamps = async (): Promise<unknown> =>
      (
        await db
          .selectFrom('events')
          .select(['id', 'updatedAt'])
          .where('gameId', '=', gameId)
          .orderBy('atBatIndex')
          .execute()
      ).map(row => [row.id, new Date(row.updatedAt).toISOString()])
    const before = await stamps()

    // A ball to the next batter: the at-bat in progress, kept on the game
    // row, takes it; no stored play moves.
    const scoring = await appSession(gameId)
    try {
      expect(scoring.apply({ type: 'pitch', call: 'B' }).problems).deep.equals(
        []
      )
      await scoring.flush()
      expect(scoring.problem).equals(null)
    } finally {
      scoring.close()
    }
    expect(await stamps()).deep.equals(before)
    expect(await changed()).equals(true)
  })

  it('answers changedSinceImport false after the radar fills in a speed an import left out', async function () {
    const made = await call('POST', '/api/import/v1/games', {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date(START + 5 * 3_600_000).toISOString(),
      divisionId: division,
      externalId: { system: 'demo', kind: 'event', id: 'changed-radar' }
    })
    const gameId = (made.body.game as { id: string }).id
    const changed = async (): Promise<boolean> => {
      const found = await call(
        'GET',
        '/api/import/v1/games?externalSystem=demo&externalKind=event&externalId=changed-radar'
      )
      const [game] = found.body.games as Array<{ changedSinceImport: boolean }>
      return game.changedSinceImport
    }
    expect((await plays(gameId, body)).status).equals(200)
    expect(await changed()).equals(false)
    // A reading at the first pitch's moment, logged after the import.
    const stored = await rows(gameId)
    const target = stored
      .flatMap(row => radarTargets(row.gumbo))
      .find(one => !one.inPlay)
    expect(target, 'a timed pitch').not.equals(undefined)
    await logScoreboard(db, {
      gameId,
      version: 1,
      at: target!.at,
      cause: 'publisher',
      actorId: null,
      publisher: { state: { pitchSpeed: 83 }, receivedAt: Date.now() },
      overrides: NO_OVERRIDES,
      radar: { pitchSpeed: 83 }
    })
    await refreshRadarSpeeds(db, gameId)
    expect(JSON.stringify(await rows(gameId))).not.equals(
      JSON.stringify(stored)
    )
    expect(await changed()).equals(false)
  })

  it('refuses someone who may not score the game', async function () {
    const gameId = await newGame()
    const before = await everything(gameId)
    for (const method of ['PUT', 'POST'] as const) {
      const answer = await call(
        method,
        `/api/import/v1/games/${gameId}/plays`,
        body,
        stranger.token
      )
      expect(answer.status, method).equals(403)
    }
    expect(
      (
        await call(
          'GET',
          `/api/import/v1/teams/${home}/people`,
          undefined,
          stranger.token
        )
      ).status
    ).equals(403)
    expect(await everything(gameId)).deep.equals(before)
  })

  /** A key of `owner`'s with these permissions, straight into its table. */
  const keyWith = async (
    permissions: ApiKeyPermission[],
    owner: string = scorer.userId
  ): Promise<{ id: string; key: string }> => {
    const key = `${USER_API_KEY_PREFIX}${makeToken()}`
    const id = makeId('userApiKey')
    await db
      .insertInto('user_api_keys')
      .values({
        id,
        user_id: owner,
        name: 'Importer key',
        token_hash: hashToken(key),
        secret_sealed: 'unused-test-seal',
        permissions
      })
      .execute()
    return { id, key }
  }

  /** An hour no other game of these teams has. */
  let hours = 100
  const keyedHour = (): number => ++hours * 3_600_000

  type Asked = [method: string, path: string, sent?: unknown]
  /** Every route a key may call but the document, reads then writes. */
  const askedOf = (gameId: string, eventId: string): Asked[] => [
    [
      'GET',
      '/api/import/v1/games?externalSystem=demo&externalKind=event&externalId=found-1'
    ],
    [
      'GET',
      '/api/import/v1/people?externalSystem=demo&externalKind=player&externalId=p-1'
    ],
    [
      'POST',
      '/api/import/v1/games',
      {
        homeTeamId: home,
        awayTeamId: away,
        startAt: new Date(START + keyedHour()).toISOString(),
        divisionId: division,
        externalId: { system: 'demo', kind: 'event', id: eventId }
      }
    ],
    [
      'POST',
      `/api/import/v1/games/${gameId}/people`,
      {
        people: [
          {
            side: 'away',
            externalId: { system: 'demo', kind: 'player', id: `p-${eventId}` },
            firstName: 'Keyed',
            lastName: 'Guest',
            jersey: '99'
          }
        ]
      }
    ],
    ['PUT', `/api/import/v1/games/${gameId}/plays?dryRun=1`, body],
    ['PUT', `/api/import/v1/games/${gameId}/plays`, body]
  ]

  const refusesAll = async (key: string, asked: Asked[]): Promise<void> => {
    for (const [method, path, sent] of asked) {
      const answer = await call(method, path, sent, key)
      expect(answer.status, `${method} ${path}`).equals(403)
      expect(answer.body.message).equals('This API key cannot do that')
    }
  }

  it('refuses a user API key without Import games on every route, whatever else it holds', async function () {
    const { key } = await keyWith(
      API_KEY_AREAS.filter(area => area !== 'import').flatMap(
        (area): ApiKeyPermission[] => [`${area}:read`, `${area}:write`]
      )
    )
    const gameId = await newGame()
    const before = await everything(gameId)
    await refusesAll(key, [
      ...askedOf(gameId, 'keyed-1'),
      ['POST', `/api/import/v1/games/${gameId}/plays`, body],
      ['GET', `/api/import/v1/teams/${home}/people`]
    ])
    expect(await everything(gameId)).deep.equals(before)
    // The key itself is good where its families reach: past the ceiling,
    // the scoring route answers the body, not the key.
    const scoring = await call(
      'POST',
      `/api/v1/games/${gameId}/events`,
      { plays: 'none' },
      key
    )
    expect(scoring.status).equals(400)
    // The document names no game, and answers anybody.
    expect(
      (await call('GET', '/api/import/v1/openapi.json', undefined, key)).status
    ).equals(200)
  })

  it('takes an import from a key holding Import games write, as its owner', async function () {
    const { key } = await keyWith(['import:read', 'import:write'])
    const gameId = await newGame()
    for (const [method, path, sent] of askedOf(gameId, 'keyed-2')) {
      const answer = await call(method, path, sent, key)
      expect(answer.status, `${method} ${path}`).within(200, 201)
    }
    // The plays are stored as a signed-in session's import stores them.
    const plain = await newGame()
    expect((await plays(plain, body)).status).equals(200)
    const stored = async (id: string): Promise<unknown[]> =>
      (await rows(id)).map(row => [row.atBatIndex, row.startTime])
    expect(await stored(gameId))
      .deep.equals(await stored(plain))
      .and.lengthOf.greaterThan(5)
    // It is no way past the rest of the API.
    await refusesAll(key, [
      ['GET', `/api/import/v1/teams/${home}/people`],
      ['GET', '/api/v1/events?when=all'],
      ['GET', `/api/v1/games/${gameId}/events`],
      ['POST', `/api/v1/games/${gameId}/events`, { plays: [] }],
      ['GET', `/api/v1/teams/${home}/roster`],
      ['GET', '/api/v1/users?externalId=p-1']
    ])
  })

  it('only reads with Import games read', async function () {
    const { key } = await keyWith(['import:read'])
    const gameId = await newGame()
    const before = await everything(gameId)
    const asked = askedOf(gameId, 'keyed-3')
    for (const [method, path] of asked.filter(([method]) => method === 'GET'))
      expect((await call(method, path, undefined, key)).status, path).equals(
        200
      )
    await refusesAll(
      key,
      asked.filter(([method]) => method !== 'GET')
    )
    expect(await everything(gameId)).deep.equals(before)
  })

  it('refuses a revoked key, and one whose owner no longer scores', async function () {
    const gameId = await newGame()
    const before = await everything(gameId)
    const gone = await keyWith(['import:read', 'import:write'])
    await db
      .updateTable('user_api_keys')
      .set({ revoked_at: new Date() })
      .where('id', '=', gone.id)
      .execute()
    for (const [method, path, sent] of askedOf(gameId, 'keyed-4'))
      expect((await call(method, path, sent, gone.key)).status, path).equals(
        401
      )

    const leaver = await addPerson(db, 'leaver', { owns: home })
    const { key } = await keyWith(
      ['import:read', 'import:write'],
      leaver.userId
    )
    const preview = askedOf(gameId, 'keyed-5').filter(([method, path]) =>
      method === 'GET' ? !path.includes('/games?') : path.includes('dryRun')
    )
    expect(preview).lengthOf(2)
    for (const [method, path, sent] of preview)
      expect((await call(method, path, sent, key)).status, path).equals(200)
    await db
      .deleteFrom('memberships')
      .where('user_id', '=', leaver.userId)
      .execute()
    for (const [method, path, sent] of askedOf(gameId, 'keyed-5')) {
      const answer = await call(method, path, sent, key)
      // A lookup of a game answers only those the caller may score: none.
      if (path.includes('/games?')) expect(answer.body.games).deep.equals([])
      else expect(answer.status, `${method} ${path}`).within(403, 404)
    }
    expect(await everything(gameId)).deep.equals(before)
  })

  it('finds people by their ids in another app, saying no more than who they are', async function () {
    const [known, other] = players.home
    const unseen = await addPerson(db, 'unseen')
    const ids: Array<[string, string, string, string]> = [
      ['demo', 'player', 'look-1', userOf(known)],
      ['demo', 'player', 'look-1b', userOf(known)],
      ['demo', 'player', 'look-2', userOf(other)],
      ['elsewhere', 'player', 'look-3', userOf(other)],
      ['demo', 'login', 'look-4', userOf(other)],
      ['demo', 'player', 'look-5', unseen.userId]
    ]
    await db
      .insertInto('external_ids')
      .values(
        ids.map(([system, kind, externalId, userId]) => ({
          id: makeId('externalId'),
          entity_type: 'user',
          entity_id: userId,
          system,
          kind,
          external_id: externalId,
          created_at: new Date()
        }))
      )
      .execute()
    const { key } = await keyWith(['import:read'])
    const look = async (query: string, token = key): Promise<Answer> =>
      await call('GET', `/api/import/v1/people?${query}`, undefined, token)
    const exact = 'externalSystem=demo&externalKind=player'
    const found = await look(
      `${exact}&${ids.map(([, , id]) => `externalId=${id}`).join('&')}&externalId=nobody&externalId=look-1`
    )
    expect(found.status).equals(200)
    const nobody = { userId: null, gumboId: null }
    expect(found.body).deep.equals({
      people: [
        { externalId: 'look-1', userId: userOf(known), gumboId: known },
        { externalId: 'look-1b', userId: userOf(known), gumboId: known },
        { externalId: 'look-2', userId: userOf(other), gumboId: other },
        // Another app's id, an id of another kind, and somebody on no team
        // the owner sees: each as if nobody held it.
        { externalId: 'look-3', ...nobody },
        { externalId: 'look-4', ...nobody },
        { externalId: 'look-5', ...nobody },
        { externalId: 'nobody', ...nobody },
        // One asked for twice is answered twice, in its place.
        { externalId: 'look-1', userId: userOf(known), gumboId: known }
      ]
    })
    // The person signed in is answered alike, and nobody who scores nothing.
    const one = `${exact}&externalId=look-2`
    expect((await look(one, scorer.token)).body).deep.equals({
      people: [{ externalId: 'look-2', userId: userOf(other), gumboId: other }]
    })
    expect((await look(one, stranger.token)).status).equals(403)
    const many = (count: number): string =>
      Array.from({ length: count }, (_, i) => `externalId=many-${i}`).join('&')
    expect((await look(`${exact}&${many(100)}`)).status).equals(200)
    for (const wrong of [
      `${exact}&${many(101)}`,
      exact,
      `${exact}&externalId=`,
      'externalKind=player&externalId=look-1',
      'externalSystem=demo&externalId=look-1',
      'externalSystem=&externalKind=player&externalId=look-1'
    ])
      expect((await look(wrong)).status, wrong.slice(0, 40)).equals(400)
  })

  it('never takes one player for another by his name and jersey', async function () {
    const seat = async (
      gameId: string,
      id: string,
      kind = 'player'
    ): Promise<{ userId: string; created: boolean }> => {
      const answer = await call(
        'POST',
        `/api/import/v1/games/${gameId}/people`,
        {
          people: [
            {
              side: 'away',
              externalId: { system: 'demo', kind, id },
              // As a member of the team is called and numbered.
              firstName: 'Wren',
              lastName: '1',
              jersey: '1'
            }
          ]
        }
      )
      expect(answer.status, JSON.stringify(answer.body)).equals(200)
      return (
        answer.body.people as Array<{ userId: string; created: boolean }>
      )[0]
    }
    const gameId = await newGame()
    const first = await seat(gameId, 'same-1')
    const second = await seat(gameId, 'same-2')
    const third = await seat(gameId, 'same-1', 'other')
    expect([first.created, second.created, third.created]).deep.equals([
      true,
      true,
      true
    ])
    const everybody = [first, second, third].map(one => one.userId)
    expect(new Set([...everybody, ...players.away.map(userOf)])).property(
      'size',
      3 + players.away.length
    )
    // His own id finds him again, in another game too.
    for (const again of [gameId, await newGame()])
      expect(await seat(again, 'same-1')).deep.include({
        userId: first.userId,
        created: false
      })
  })

  it('refuses a play naming somebody the game does not have, and says who', async function () {
    const gameId = await newGame()
    const before = await everything(gameId)
    const nobody = makeId('user')
    const sent = JSON.parse(
      JSON.stringify(body).replaceAll(userOf(players.away[0]), nobody)
    ) as unknown
    const answer = await plays(gameId, sent)
    expect(answer.status).equals(422)
    expect(answer.body.code).equals('unknownPlayer')
    expect(answer.body.message).includes(nobody)
    expect(await everything(gameId)).deep.equals(before)
  })

  it('makes a game only between the teams and in the division it is told, and takes no other for it', async function () {
    const games = async (): Promise<string[]> =>
      (await db.selectFrom('games').select('id').orderBy('id').execute()).map(
        row => row.id
      )
    const at = new Date(START + keyedHour()).toISOString()
    const asked = {
      homeTeamId: home,
      awayTeamId: away,
      startAt: at,
      divisionId: division,
      externalId: { system: 'demo', kind: 'event', id: 'exact-1' }
    }
    const post = async (change: Record<string, unknown>): Promise<Answer> =>
      await call('POST', '/api/import/v1/games', { ...asked, ...change })
    const made = await post({})
    expect(made.status, JSON.stringify(made.body)).equals(201)
    const gameId = (made.body.game as { id: string }).id
    const before = await games()

    const other = (id: string): Record<string, unknown> => ({
      externalId: { system: 'demo', kind: 'event', id }
    })
    const later = { startAt: new Date(START + keyedHour()).toISOString() }
    const noTeam = makeId('team')
    const noDivision = makeId('division')
    const refusals: Array<[string, Record<string, unknown>, string]> = [
      ['an unknown home team', { homeTeamId: noTeam }, noTeam],
      ['an unknown away team', { awayTeamId: noTeam }, noTeam],
      [
        'an unknown division',
        { ...other('exact-2'), ...later, divisionId: noDivision },
        noDivision
      ],
      [
        'no division, though the date is in one',
        { ...other('exact-2'), ...later, divisionId: undefined },
        'divisionId'
      ],
      // The same teams at the same moment, under another id or another kind.
      ['another id for a game that is there', other('exact-2'), gameId],
      [
        'another kind of the same id',
        { externalId: { system: 'demo', kind: 'match', id: 'exact-1' } },
        gameId
      ]
    ]
    for (const [what, change, named] of refusals) {
      const answer = await post(change)
      expect(answer.status, what).within(400, 409)
      expect(answer.body.message, what).includes(named)
    }
    expect(await games()).deep.equals(before)

    // A merged team is refused naming the one it is now, but only to
    // somebody who may make the game.
    const [gone, stays] = ['Merged Gulls', 'Merged Terns'].map(name => ({
      id: makeId('team'),
      name,
      kind: 'external' as const
    }))
    await db.insertInto('teams').values([gone, stays]).execute()
    await db
      .updateTable('teams')
      .set({ merged_into: stays.id })
      .where('id', '=', gone.id)
      .execute()
    const merged = { ...asked, ...other('exact-4'), ...later }
    const toGone = await post({ ...merged, awayTeamId: gone.id })
    expect(toGone.status).equals(409)
    expect(toGone.body.message).includes(stays.id)
    const outsider = await call(
      'POST',
      '/api/import/v1/games',
      { ...merged, awayTeamId: gone.id },
      stranger.token
    )
    expect(outsider.status).equals(403)
    expect(JSON.stringify(outsider.body)).not.includes(stays.id)
    expect(await games()).deep.equals(before)

    // Its own id finds it, and other teams under that id are refused.
    const again = await post({ divisionId: undefined })
    expect(again.status).equals(200)
    expect((again.body.game as { id: string }).id).equals(gameId)
    const third = await addTeam(db, 'Import Terns')
    const wrong = await post({ awayTeamId: third })
    expect(wrong.status).equals(409)
    expect(wrong.body.message).includes(gameId).and.includes(third)
    // So is another division than the one it counts in, known or not.
    const elsewhere = await post({ divisionId: noDivision })
    expect(elsewhere.status).equals(409)
    expect(elsewhere.body.message).includes(division).and.includes(noDivision)
    expect(
      await db
        .selectFrom('games')
        .select(['home_team_id', 'away_team_id'])
        .where('id', '=', gameId)
        .executeTakeFirst()
    ).deep.equals({ home_team_id: home, away_team_id: away })

    // Wherever the game counts, a second between them then is not made.
    await db
      .updateTable('games')
      .set({ division_id: null })
      .where('id', '=', gameId)
      .execute()
    const twin = await post(other('exact-3'))
    expect(twin.status).equals(409)
    expect(twin.body.message).includes(gameId)
    expect(
      (await games()).filter(id => id !== gameId && !before.includes(id))
    ).deep.equals([])
  })

  it('holds one game at a time between two teams, a cancelled one aside', async function () {
    const [first, second] = [keyedHour(), keyedHour()].map(hour =>
      new Date(START + hour).toISOString()
    )
    const post = async (
      id: string,
      startAt: string,
      more: Record<string, unknown> = {}
    ): Promise<Answer> =>
      await call('POST', '/api/import/v1/games', {
        homeTeamId: home,
        awayTeamId: away,
        startAt,
        divisionId: division,
        externalId: { system: 'demo', kind: 'event', id },
        ...more
      })
    const idOf = (answer: Answer): string =>
      (answer.body.game as { id: string }).id
    const one = await post('slot-1', first)
    const two = await post('slot-2', second)
    expect([one.status, two.status]).deep.equals([201, 201])

    // Moved onto the other game's time: refused, and left where it was.
    const moved = await post('slot-2', first)
    expect(moved.status).equals(409)
    expect(moved.body.message).includes(idOf(one))
    expect(
      (
        await db
          .selectFrom('games')
          .select('start_at')
          .where('id', '=', idOf(two))
          .executeTakeFirstOrThrow()
      ).start_at.toISOString()
    ).equals(second)

    // Cancelled, the first leaves its time free, and cannot come back to it.
    expect(
      (await post('slot-1', first, { status: 'cancelled' })).status
    ).equals(200)
    expect((await post('slot-3', first)).status).equals(201)
    expect((await post('slot-1', first)).status).equals(200)
    expect(
      (await post('slot-1', first, { status: 'scheduled' })).status
    ).equals(409)
    // One first sent as cancelled holds no time either.
    expect(
      (await post('slot-4', first, { status: 'cancelled' })).status
    ).equals(201)
  })

  it('makes no game under an id that already names something else', async function () {
    const id = 'taken-1'
    await db
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'team',
        entity_id: home,
        system: 'demo',
        kind: 'event',
        external_id: id,
        created_at: new Date()
      })
      .execute()
    const startAt = new Date(START + keyedHour())
    const answer = await call('POST', '/api/import/v1/games', {
      homeTeamId: home,
      awayTeamId: away,
      startAt: startAt.toISOString(),
      divisionId: division,
      externalId: { system: 'demo', kind: 'event', id }
    })
    expect(answer.status).equals(409)
    expect(answer.body.message).includes(id)
    expect(
      await db
        .selectFrom('games')
        .select('id')
        .where('start_at', '=', startAt)
        .execute()
    ).deep.equals([])
  })

  it('never moves a game to another outside opponent, nor to the other side', async function () {
    const [gulls, terns] = ['Outside Gulls', 'Outside Terns'].map(name => ({
      id: makeId('team'),
      name,
      kind: 'external' as const,
      custodian_type: 'team' as const,
      custodian_id: home
    }))
    await db.insertInto('teams').values([gulls, terns]).execute()
    const asked = {
      homeTeamId: home,
      awayTeamId: gulls.id,
      startAt: new Date(START + keyedHour()).toISOString(),
      divisionId: division,
      externalId: { system: 'demo', kind: 'event', id: 'outside-1' }
    }
    const made = await call('POST', '/api/import/v1/games', asked)
    expect(made.status, JSON.stringify(made.body)).equals(201)
    const gameId = (made.body.game as { id: string }).id
    for (const status of ['scheduled', 'final'] as const) {
      await db
        .updateTable('games')
        .set({ status })
        .where('id', '=', gameId)
        .execute()
      for (const teams of [
        { awayTeamId: terns.id },
        { homeTeamId: gulls.id, awayTeamId: home }
      ]) {
        const answer = await call('POST', '/api/import/v1/games', {
          ...asked,
          ...teams
        })
        expect(answer.status, status).equals(409)
        expect(answer.body.message).includes(gameId)
      }
      expect(
        await db
          .selectFrom('games')
          .select(['home_team_id', 'away_team_id'])
          .where('id', '=', gameId)
          .executeTakeFirst()
      ).deep.equals({ home_team_id: home, away_team_id: gulls.id })
    }
  })

  it('takes the first plays of a game by PUT alone, its lineups saved or not, and stores them as sent', async function () {
    const gameId = await newGame()
    const sent = structuredClone(body) as {
      plays: Array<{ actions: unknown[]; actionTimes: string[] }>
    }
    sent.plays[0].actions.shift()
    sent.plays[0].actionTimes.shift()
    const refused = async (): Promise<void> => {
      const before = await everything(gameId)
      for (const given of [sent, body]) {
        const answer = await plays(gameId, given, { method: 'POST' })
        expect(answer.status).equals(422)
        expect(answer.body).deep.include({
          play: 0,
          action: 0,
          code: 'malformed'
        })
      }
      expect(await everything(gameId)).deep.equals(before)
    }
    await refused()
    // Lineups saved before the game are no plays to follow either.
    const whole = await imported()
    const first = recordOf((await rows(whole))[0].gumbo, sides())!
    const pregame: unknown = JSON.parse(
      JSON.stringify({
        ...first,
        actions: [{ type: 'lineup', kind: 'roster', setup: first.setupBefore }]
      })
    )
    await db
      .updateTable('games')
      .set({ pregame })
      .where('id', '=', gameId)
      .execute()
    await refused()
    const put = await plays(gameId, body)
    expect(put.status, JSON.stringify(put.body)).equals(200)
    const records = async (id: string): Promise<unknown> =>
      comparable(
        (await rows(id)).map(row => recordOf(row.gumbo, sides())),
        id
      )
    expect(await records(gameId)).deep.equals(await records(whole))
  })
})
