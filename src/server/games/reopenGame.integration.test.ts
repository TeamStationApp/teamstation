import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { type Selectable, sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'
import { Client } from 'pg'
import WebSocket from 'ws'

import {
  asBoxScore,
  asStoredGameAnswer,
  type ReopenAnswer,
  type ReopenConfirmed
} from '../../common/api'
import {
  GAME_SOCKET_PROTOCOL,
  type GameSocketReply,
  PROTOCOL_HEADER
} from '../../common/gameSocket'
import { asPostEventsBody, type GumboPlay } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import {
  SCORING_FEATURES,
  type ScoringAction
} from '../../common/scoring/actions'
import { storedRecordOf } from '../../common/scoring/gumbo'
import { WITHDRAWN_GAME } from '../../common/scoring/playsLost'
import type { ReopenEffect } from '../../common/scoring/reopenEffect'
import { ruleChoicesError } from '../../common/scoring/rules'
import { ScoringSession, type StoredGame } from '../../common/scoring/session'
import { setupOf } from '../../common/scoring/state'
import { SCORING_FEATURE_HEADER } from '../../common/scoring/teamRecord'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { asImported } from '../../test/replayGameFixture'
import { createSession } from '../auth/sessions'
import type { Database } from '../db/database'
import {
  createAccount,
  type FixtureManifest,
  makeNonce,
  type WorldContext
} from '../dev/fixtures/accounts'
import { runReopenGames, SCORE_ONLY } from '../dev/fixtures/reopenGames'
import { gamePlaysDigest, postGamePlays, readPlays } from '../events/postPlays'
import { lockGameRules, RELEASED_LOCK } from '../gameRules/lock'
import { forfeitRoutes } from '../routes/forfeit'
import { gameRulesRoutes } from '../routes/gameRules'
import { recapRoutes } from '../routes/recap'
import { contextOf } from '../scoring/replayContext'
import { attachGameSocket, type GameSocketHandle } from '../socket/gameSocket'
import { BUILD_GAP_MS, drain } from '../statsBuilder/builder'
import { FORFEIT_STANDS, REOPEN_REFUSED } from './reopenGame'
import { PLAYS_CHANGED } from './resetSwap'

type Json = Record<string, unknown>
type Row = Selectable<Database['games']>

const END_GAME: ScoringAction = { type: 'gameFlow', kind: 'endGame' }
const STRIKE: ScoringAction = { type: 'pitch', call: 'C' }

/** The kinds of final game, and what a reopen does to each. */
const EFFECTS: Record<string, ReopenEffect> = {
  recordedFinal: 'undo',
  convertedFinal: 'undo',
  unpitchedFinal: 'undo',
  scoreOnlyFinal: 'scoreOnly',
  totalsOnlyFinal: 'scoreOnly',
  importedFinal: 'deletePlays'
}

/**
 * Reopening a finished game, through the API of a real server: every game of
 * the `reopen-games` world, with a second client's socket on it.
 */
describe('reopening a finished game', function () {
  this.timeout(120000)
  let f: GroupFixture
  let server: Server
  let socket: GameSocketHandle
  let socketUrl = ''
  let world: FixtureManifest
  let tokens: Record<string, string> = {}
  const clients: WebSocket[] = []

  before(async function () {
    f = await groupFixture(undefined, undefined, (app, { db }) => {
      app.use('/api/v1', forfeitRoutes(db))
      app.use('/api/v1', recapRoutes(db))
      app.use('/api/v1', gameRulesRoutes(db))
    })
    const { rows } = await sql<{
      name: string
    }>`select current_database() as name`.execute(f.h.db)
    server = createServer()
    socket = attachGameSocket(
      server,
      f.h.db,
      testDatabaseUrl.replace(/\/[^/]*$/, `/${rows[0].name}`),
      {
        pingMs: 60000,
        recheckMs: 60000,
        log: () => {},
        fanout: { coalesceMs: 10, log: () => {} }
      }
    )
    await socket.fanout.listening
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve)
    })
    socketUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/socket`
  })
  after(async function () {
    for (const client of clients) client.terminate()
    await socket?.close()
    if (server?.listening)
      await new Promise<void>(resolve => {
        server.close(() => {
          resolve()
        })
      })
    await f?.h.close()
  })
  beforeEach(async function () {
    const context: WorldContext = {
      db: f.h.db,
      mailbox: 'testmailbox@example.test',
      nonce: makeNonce()
    }
    world = await runReopenGames(context)
    const stranger = await createAccount(context, 'reopen-test', 'stranger', {
      first: 'Joe',
      last: 'Torre'
    })
    tokens = {}
    for (const [name, { userId }] of Object.entries({
      ...world.accounts,
      stranger
    }))
      tokens[name] = (await createSession(f.h.db, userId, name)).token
  })

  // ---- The API, as an account ----

  async function call(
    who: string | null,
    method: string,
    path: string,
    body?: unknown,
    key?: string
  ): Promise<{ status: number; body: Json }> {
    const response = await fetch(`${f.h.origin}/api/v1${path}`, {
      method,
      headers: {
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
        [SCORING_FEATURE_HEADER]: SCORING_FEATURES,
        ...(who == null ? {} : { authorization: `Bearer ${tokens[who]}` }),
        ...(key == null ? {} : { 'idempotency-key': key }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    return { status: response.status, body: (await response.json()) as Json }
  }

  async function ok<T = Json>(
    who: string,
    method: string,
    path: string,
    body?: unknown
  ): Promise<T> {
    const answer = await call(who, method, path, body)
    expect(answer.status, JSON.stringify(answer.body)).equals(200)
    return answer.body as T
  }

  interface Scheduling {
    plays: { playsDigest: string; generation: number }
    reopen?: { effect: ReopenEffect; atBats: number; innings: number }
  }
  const scheduling = async (who: string, gameId: string): Promise<Scheduling> =>
    await ok<Scheduling>(who, 'GET', `/games/${gameId}/scheduling`)

  /** What the scheduling answer has a scorer confirm. */
  async function confirmedOf(
    gameId: string,
    who = 'scorer'
  ): Promise<ReopenConfirmed> {
    const { plays, reopen } = await scheduling(who, gameId)
    expect(reopen, 'offered').not.equals(undefined)
    return {
      effect: reopen!.effect,
      playsDigest: plays.playsDigest,
      generation: plays.generation
    }
  }

  /** Reopens a game as its settings do. */
  async function reopen(gameId: string, who = 'scorer'): Promise<ReopenAnswer> {
    return await ok<ReopenAnswer>(
      who,
      'POST',
      `/games/${gameId}/reopen`,
      await confirmedOf(gameId, who)
    )
  }

  // ---- What the database holds ----

  const row = async (gameId: string): Promise<Row> =>
    await f.h.db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
  const plays = async (gameId: string): Promise<GumboPlay[]> =>
    (await readPlays(f.h.db, gameId)).map(play => play.gumbo as GumboPlay)
  const eventTypes = async (gameId: string): Promise<string[]> =>
    (await plays(gameId)).map(play => play.result.eventType)
  const archives = async (gameId: string): Promise<Json[]> =>
    await f.h.db
      .selectFrom('game_play_archives')
      .selectAll()
      .where('game_id', '=', gameId)
      .execute()
  const audits = async (gameId: string): Promise<Json[]> =>
    await f.h.db
      .selectFrom('audit_log')
      .selectAll()
      .where('entity_id', '=', gameId)
      .where('path', 'like', '%/reopen')
      .execute()

  /** Everything of a game a refused reopen must leave alone. */
  async function whole(gameId: string): Promise<unknown> {
    return JSON.parse(
      JSON.stringify({
        game: await row(gameId),
        plays: await plays(gameId),
        archives: await archives(gameId),
        audits: await audits(gameId)
      })
    )
  }

  // ---- The scoring screen ----

  /** The game as the scoring screen opens it, saving through the API. */
  async function scoring(gameId: string): Promise<ScoringSession> {
    const load = async (): Promise<StoredGame> =>
      asStoredGameAnswer(await ok('scorer', 'GET', `/games/${gameId}/events`))
    const game = await row(gameId)
    // With no record to open on, the screen starts from the teams' lineups:
    // the ones the world's other games were scored with.
    const context =
      (await contextOf(f.h.db, gameId, game, await load())) ??
      (await contextOf(f.h.db, gameId, game, {
        plays: await plays(world.ids.recordedFinal),
        currentPlay: null
      }))
    const session = await ScoringSession.open(
      {
        load,
        save: async (_id, change) => {
          await ok('scorer', 'POST', `/games/${gameId}/events`, {
            mode: 'live',
            source: { system: 'teamstation' },
            ...change
          })
          return await load()
        }
      },
      gameId,
      context!,
      { setTimer: () => null, clearTimer: () => undefined }
    )
    expect(session.problem).equals(null)
    return session
  }

  async function score(
    session: ScoringSession,
    ...actions: ScoringAction[]
  ): Promise<void> {
    for (const action of actions)
      expect(
        session.apply(action).problems,
        JSON.stringify(action)
      ).deep.equals([])
    await session.flush()
    expect(session.problem).equals(null)
  }

  /** Reads a reopened game back: it replays, is not over, and scores on. */
  async function scoresOn(gameId: string): Promise<void> {
    expect(await eventTypes(gameId)).not.includes('final_score')
    const session = await scoring(gameId)
    expect(
      session.actions.filter(
        action => action.type === 'gameFlow' && action.kind === 'endGame'
      )
    ).deep.equals([])
    await score(session, STRIKE)
    session.close()
    expect((await row(gameId)).status).equals('inProgress')
  }

  async function endGame(gameId: string): Promise<void> {
    const session = await scoring(gameId)
    await score(session, END_GAME)
    session.close()
    expect((await row(gameId)).status).equals('final')
  }

  // ---- A second client ----

  /** What `member` hears of a game and of its division, from here on. */
  async function listen(gameId: string): Promise<GameSocketReply[]> {
    const client = new WebSocket(socketUrl, {
      headers: { authorization: `Bearer ${tokens.member}` }
    })
    clients.push(client)
    const frames: GameSocketReply[] = []
    client.on('message', data => {
      frames.push(
        JSON.parse((data as Buffer).toString('utf8')) as GameSocketReply
      )
    })
    await new Promise<void>((resolve, reject) => {
      client.once('open', () => {
        resolve()
      })
      client.once('error', reject)
    })
    const protocol = GAME_SOCKET_PROTOCOL
    for (const frame of [
      { type: 'subscribe', gameId, id: 'game', protocol },
      {
        type: 'subscribe',
        scope: 'group',
        kind: 'division',
        groupId: world.ids.division,
        id: 'division',
        protocol
      }
    ])
      client.send(JSON.stringify(frame))
    await heard(
      frames,
      all => all.filter(frame => frame.type === 'subscribed').length === 2
    )
    frames.length = 0
    return frames
  }

  async function heard(
    frames: GameSocketReply[],
    check: (frames: GameSocketReply[]) => boolean
  ): Promise<void> {
    const deadline = Date.now() + 15000
    while (!check(frames)) {
      if (Date.now() > deadline)
        throw new Error(`Not heard: ${JSON.stringify(frames)}`)
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  const status =
    (value: string, generation: number) =>
    (frames: GameSocketReply[]): boolean =>
      frames.some(
        frame =>
          frame.type === 'change' &&
          frame.kind === 'game' &&
          frame.data.status === value &&
          frame.data.generation === generation
      )
  const figures = (frames: GameSocketReply[]): boolean =>
    frames.some(frame => frame.type === 'changed' && frame.scope === 'group')
  const playsAgain = (frames: GameSocketReply[]): boolean =>
    frames.some(frame => frame.type === 'change' && frame.kind === 'playEdits')

  const played = async (): Promise<number> => {
    const rows = (await ok<unknown>(
      'member',
      'GET',
      `/divisions/${world.ids.division}/standings`
    )) as Array<{ teamId: string; played: number }>
    return rows.find(team => team.teamId === world.ids.homeTeam)!.played
  }

  // ---- E1 to E11 ----

  it('E1: undoes End Game on a game scored here, for everyone who has it open', async function () {
    const id = world.ids.recordedFinal
    const final = await plays(id)
    const before = await row(id)
    const counted = await played()
    const frames = await listen(id)

    expect(await reopen(id)).deep.equals({
      status: 'inProgress',
      generation: before.play_generation,
      reopened: true
    })
    const reopened = await plays(id)
    const opened = await row(id)
    expect(opened.scoringOwner).equals('teamstation')
    expect([opened.away_score, opened.home_score]).deep.equals([
      before.away_score,
      before.home_score
    ])
    await heard(frames, status('inProgress', before.play_generation))
    await heard(frames, playsAgain)
    await heard(frames, figures)
    expect(await played()).equals(counted - 1)
    expect(await archives(id)).deep.equals([])
    const [audit, ...more] = await audits(id)
    expect(more).deep.equals([])
    expect(audit).includes({
      actor_user_id: world.accounts.scorer.userId,
      method: 'POST',
      entity_type: 'game'
    })
    const scores = { home: before.home_score, away: before.away_score }
    const teams = { home: world.ids.homeTeam, away: world.ids.awayTeam }
    expect(audit.before).deep.equals({
      teams,
      status: 'final',
      scores,
      plays: final.length,
      generation: before.play_generation
    })
    expect(audit.after).deep.equals({
      teams,
      status: 'inProgress',
      scores,
      plays: reopened.length,
      generation: before.play_generation,
      effect: 'undo'
    })

    // End Game again makes the game it was, and a reopen the one before it.
    const { currentPlay } = opened
    await endGame(id)
    expect(await played()).equals(counted)
    expect((await plays(id)).map(play => play.result)).deep.equals(
      final.map(play => play.result)
    )
    expect((await reopen(id)).status).equals('inProgress')
    expect(await plays(id)).deep.equals(reopened)
    expect((await row(id)).currentPlay).deep.equals(currentPlay)
    await scoresOn(id)
  })

  it('E1: puts a game that ended before its first pitch back on the schedule', async function () {
    const id = world.ids.unpitchedFinal
    expect((await row(id)).status).equals('final')
    expect(await reopen(id)).includes({ status: 'scheduled', reopened: true })
    expect(await eventTypes(id)).not.includes('final_score')
    await scoresOn(id)
  })

  it('E2: keeps a roster change made before End Game', async function () {
    const id = world.ids.inProgressGame
    const { rows } = await sql<{ user_id: string }>`
      select user_id from memberships
      where team_id = ${world.ids.homeTeam} and is_player
      order by jersey::int desc limit 1`.execute(f.h.db)
    await ok('all', 'PUT', `/games/${id}/unroster`, {
      userId: rows[0].user_id,
      side: 'home',
      rostered: false
    })
    const { unrostered } = await row(id)
    expect(Object.values(unrostered as object).flat()).has.length(1)
    const changes = async (): Promise<ScoringAction[]> => {
      const session = await scoring(id)
      session.close()
      return session.actions.filter(
        action => action.type === 'lineup' && action.kind === 'roster'
      )
    }
    const made = await changes()
    expect(made).has.length(1)
    await endGame(id)
    await reopen(id)
    expect((await row(id)).unrostered).deep.equals(unrostered)
    expect(await changes()).deep.equals(made)
    await scoresOn(id)
  })

  /** A game of the same two teams, not in the world. */
  async function anotherGame(): Promise<string> {
    const id = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: world.ids.homeTeam,
        away_team_id: world.ids.awayTeam,
        division_id: world.ids.division,
        start_at: new Date(Date.now() - 3 * 86_400_000)
      })
      .execute()
    return id
  }

  it('E2: reopens an import given records, with a final score and once taken over', async function () {
    const id = world.ids.convertedFinal
    const converted = await plays(id)
    const last = converted[converted.length - 1]
    expect(storedRecordOf(last)?.actions.at(-1)).deep.equals(END_GAME)
    expect((await row(id)).scoringOwner).not.equals('teamstation')
    const imported = converted.map(asImported)
    const post = async (gameId: string, sent: unknown[]): Promise<void> => {
      await postGamePlays(
        f.h.db,
        gameId,
        asPostEventsBody({ plays: sent, source: { system: 'outsideScorer' } })
      )
    }
    const withFinal = await anotherGame()
    await post(withFinal, [
      ...imported,
      {
        about: {
          atBatIndex: imported.length,
          inning: last.about.inning,
          halfInning: last.about.halfInning,
          isTopInning: last.about.isTopInning,
          isComplete: true
        },
        result: {
          eventType: 'final_score',
          awayScore: last.result.awayScore,
          homeScore: last.result.homeScore
        }
      }
    ])
    expect(await eventTypes(withFinal)).includes('final_score')
    const takenOver = await anotherGame()
    await post(takenOver, imported)
    const scorer = await scoring(takenOver)
    await ok('scorer', 'POST', `/games/${takenOver}/events`, {
      mode: 'live',
      source: { system: 'teamstation' },
      ...scorer.wholeChange()
    })
    scorer.close()
    expect(await row(takenOver)).includes({
      scoringOwner: 'teamstation',
      status: 'final'
    })

    // The teams' own lineups, which an old game's must not replace.
    const defaults = async (): Promise<unknown> =>
      await f.h.db
        .selectFrom('teams')
        .select(['id', 'default_lineup'])
        .where('id', 'in', [
          (await row(id)).home_team_id,
          (await row(id)).away_team_id
        ])
        .orderBy('id')
        .execute()
    for (const [name, gameId] of Object.entries({ id, withFinal, takenOver })) {
      const before = await defaults()
      const { away_score: away, home_score: home } = await row(gameId)
      expect(await reopen(gameId), name).includes({
        status: 'inProgress',
        reopened: true
      })
      expect(await row(gameId), name).includes({
        scoringOwner: 'teamstation',
        away_score: away,
        home_score: home
      })
      expect(await defaults(), name).deep.equals(before)
      await scoresOn(gameId)
      expect(await defaults(), name).deep.equals(before)
    }
  })

  const runs = async (
    gameId: string
  ): Promise<{ away: unknown; home: unknown; errors: unknown }> => {
    const line = (await row(gameId)).linescore as {
      away: { runs: number[] }
      home: { runs: number[]; e: unknown }
    }
    return { away: line.away.runs, home: line.home.runs, errors: line.home.e }
  }

  it('E3: carries a score with no plays into the half it was made in', async function () {
    const id = world.ids.scoreOnlyFinal
    await f.h.db
      .updateTable('games')
      .set({ fence_distance_ft: 225 })
      .where('id', '=', id)
      .execute()
    const before = await row(id)
    const frames = await listen(id)
    expect(await reopen(id)).deep.equals({
      status: 'inProgress',
      generation: before.play_generation + 1,
      reopened: true
    })
    await heard(frames, status('inProgress', before.play_generation + 1))
    await heard(frames, figures)
    const [archive, ...more] = await archives(id)
    expect(more).deep.equals([])
    expect(archive).includes({
      reason: 'reopen',
      status: 'final',
      actor_user_id: world.accounts.scorer.userId,
      play_generation: before.play_generation
    })
    expect(archive.linescore).deep.equals(before.linescore)
    expect((await row(id)).fence_distance_ft).equals(225)
    expect(await row(id)).includes({ away_score: 4, home_score: 9 })
    expect(await runs(id)).deep.include(SCORE_ONLY)

    const session = await scoring(id)
    const { linescore } = session.state.liveData
    expect([
      linescore.currentInning,
      linescore.isTopInning,
      linescore.outs,
      linescore.teams.away.runs,
      linescore.teams.home.runs
    ]).deep.equals([6, false, 0, 4, 9])
    // A lineup save, and a first pitch taken back.
    const { defense, players } = setupOf(session.state).sides.away
    await score(session, {
      type: 'lineup',
      kind: 'substitute',
      side: 'away',
      player: players[players.length - 1],
      replaces: defense.P!,
      position: 'P'
    })
    expect((await row(id)).status).equals('inProgress')
    await score(session, STRIKE)
    expect(session.undo().problems).deep.equals([])
    await session.flush()
    expect((await row(id)).status).equals('inProgress')

    await score(session, END_GAME)
    session.close()
    expect(await row(id)).includes({
      status: 'final',
      away_score: 4,
      home_score: 9
    })
    expect(await runs(id)).deep.include(SCORE_ONLY)
    expect((await confirmedOf(id)).effect).equals('undo')
    expect(await reopen(id)).deep.equals({
      status: 'inProgress',
      generation: before.play_generation + 1,
      reopened: true
    })
    expect(await archives(id)).has.length(1)
    await scoresOn(id)
  })

  it('E4: opens a game of two totals in the 1st, with the lineups saved for it', async function () {
    const id = world.ids.totalsOnlyFinal
    const lineups = async (): Promise<{ away: { current: unknown } }> =>
      await ok('scorer', 'GET', `/games/${id}/lineups`)
    const before = await row(id)
    expect(before.pregame).not.equals(null)
    const saved = await lineups()
    expect(await reopen(id)).includes({ status: 'inProgress', reopened: true })
    expect(await row(id)).includes({
      status: 'inProgress',
      away_score: 2,
      home_score: 6
    })
    const after = await lineups()
    expect(after.away.current).deep.equals(saved.away.current)
    expect(after.away.current).not.equals(undefined)
    const session = await scoring(id)
    const { linescore } = session.state.liveData
    expect([
      linescore.currentInning,
      linescore.isTopInning,
      linescore.outs,
      linescore.teams.away.runs,
      linescore.teams.home.runs
    ]).deep.equals([1, true, 0, 2, 6])
    // The pitcher changed before the game is the one it starts with.
    await score(session, STRIKE)
    const atBat = session.state.liveData.plays.currentPlay!
    expect(atBat.playEvents.map(event => event.isPitch)).deep.equals([true])
    const { battingOrder } = session.state.liveData.boxscore.teams.away
    expect(atBat.matchup.batter.id).equals(battingOrder[0])
    session.close()
    await scoresOn(id)
  })

  it('E4: refuses a game whose saved lineups no scorer could open', async function () {
    const id = world.ids.totalsOnlyFinal
    const { pregame, currentPlay } = await row(id)
    const broken = JSON.stringify(pregame ?? currentPlay).replace(
      /"kind":"substitute"/,
      '"kind":"battingOrder","order":[999999]'
    )
    await f.h.db
      .updateTable('games')
      .set({ pregame: broken })
      .where('id', '=', id)
      .execute()
    const shown = await confirmedOf(id)
    const before = await whole(id)
    expect(
      (await call('scorer', 'POST', `/games/${id}/reopen`, shown)).status
    ).equals(409)
    expect(await whole(id)).deep.equals(before)
  })

  it('E5: archives and deletes an import that has no records, and keeps its score', async function () {
    const id = world.ids.importedFinal
    const before = await row(id)
    const imported = await plays(id)
    expect(imported.some(play => storedRecordOf(play) != null)).equals(false)
    const target = (await readPlays(f.h.db, id))[0].id
    await sql`insert into event_tag_catalog (tag) values ('defense') on conflict do nothing`.execute(
      f.h.db
    )
    await f.h.db
      .insertInto('event_tags')
      .values({
        game_id: id,
        target_id: target,
        at_bat_index: 0,
        event_index: null,
        tag: 'defense',
        assigned_by: world.accounts.scorer.userId
      })
      .execute()
    /** How many batting and pitching lines each side has. */
    const box = async (): Promise<number[]> => {
      const { batting, pitching } = asBoxScore(
        await ok('member', 'GET', `/games/${id}/box-score`)
      )
      return [world.ids.awayTeam, world.ids.homeTeam].flatMap(team =>
        [batting, pitching].map(
          lines => lines.filter(line => line.teamId === team).length
        )
      )
    }
    for (const lines of await box()) expect(lines).greaterThan(0)
    const frames = await listen(id)

    expect(await reopen(id)).deep.equals({
      status: 'inProgress',
      generation: before.play_generation + 1,
      reopened: true
    })
    await heard(frames, status('inProgress', before.play_generation + 1))
    await heard(frames, figures)
    await heard(frames, playsAgain)
    expect(await row(id)).includes({
      scoringOwner: 'teamstation',
      away_score: before.away_score,
      home_score: before.home_score
    })
    expect(new Set(await eventTypes(id))).deep.equals(
      new Set(['score_correction'])
    )
    const [archive, ...more] = await archives(id)
    expect(more).deep.equals([])
    expect(archive.reason).equals('reopen')
    expect(
      (archive.plays as Array<{ gumbo: unknown }>).map(play => play.gumbo)
    ).deep.equals(imported)
    expect(archive.tags).has.length(1)
    expect(
      await f.h.db
        .selectFrom('event_tags')
        .select('target_id')
        .where('game_id', '=', id)
        .execute()
    ).deep.equals([])
    // A game no longer final waits out the builder's gap.
    await drain(f.h.db, () => new Date(Date.now() + BUILD_GAP_MS))
    expect(await box()).deep.equals([0, 0, 0, 0])

    // A device still on the import.
    const late = await call('scorer', 'POST', `/games/${id}/events`, {
      mode: 'live',
      source: { system: 'teamstation' },
      plays: [],
      remove: [],
      currentPlay: null,
      generation: before.play_generation
    })
    expect(late.status, JSON.stringify(late.body)).equals(409)
    await scoresOn(id)
  })

  it('E6: is for whoever may score the game', async function () {
    const id = world.ids.recordedFinal
    const confirmed = await confirmedOf(id)
    const before = await whole(id)
    const send = async (who: string | null): Promise<unknown[]> => {
      const { status, body } = await call(
        who,
        'POST',
        `/games/${id}/reopen`,
        confirmed
      )
      return [status, body.message]
    }
    for (const who of ['coach', 'member'])
      expect(await send(who), who).deep.equals([403, REOPEN_REFUSED])
    expect((await send(null))[0]).equals(401)
    expect((await send('stranger'))[0]).equals(404)
    expect(
      (
        await call(
          'scorer',
          'POST',
          `/games/${makeId('game')}/reopen`,
          confirmed
        )
      ).status
    ).equals(404)
    expect(await whole(id)).deep.equals(before)
    expect((await reopen(id, 'admin')).reopened).equals(true)
  })

  it('E7: refuses a game that is not as its scorer was shown', async function () {
    const refused = async (
      id: string,
      body: unknown,
      expected: [number, string?]
    ): Promise<void> => {
      const before = await whole(id)
      const answer = await call('scorer', 'POST', `/games/${id}/reopen`, body)
      expect(answer.status, JSON.stringify(answer.body)).equals(expected[0])
      if (expected[1] != null) expect(answer.body.message).equals(expected[1])
      expect(await whole(id)).deep.equals(before)
      expect((await row(id)).status).not.equals('inProgress')
    }
    const { importedFinal, recordedFinal, scoreOnlyFinal } = world.ids
    const confirmed = await confirmedOf(importedFinal)
    for (const changed of [
      { effect: 'scoreOnly' },
      { effect: 'undo' },
      { playsDigest: 'f'.repeat(64) },
      { generation: confirmed.generation + 1 }
    ])
      await refused(importedFinal, { ...confirmed, ...changed }, [
        409,
        PLAYS_CHANGED
      ])
    for (const unread of [
      {},
      { ...confirmed, effect: 'rewind' },
      { effect: 'deletePlays' }
    ])
      await refused(importedFinal, unread, [400])

    // A record that no longer replays: its first action is one nobody has.
    const [first] = await readPlays(f.h.db, recordedFinal)
    const shown = await confirmedOf(recordedFinal)
    await sql`
      update events set gumbo = jsonb_set(gumbo,
        '{teamStation,actions,0}', '{"type":"notAnAction"}'::jsonb)
      where id = ${first.id}`.execute(f.h.db)
    await refused(recordedFinal, shown, [409, 'The stored game cannot be read'])

    const scored = await confirmedOf(scoreOnlyFinal)
    await ok('admin', 'POST', `/games/${scoreOnlyFinal}/withdrawals`, {
      teamId: world.ids.awayTeam
    })
    await refused(scoreOnlyFinal, scored, [409, WITHDRAWN_GAME])
  })

  it('E8: reopens once for one key, and for two scorers at once', async function () {
    const id = world.ids.scoreOnlyFinal
    const confirmed = await confirmedOf(id)
    const send = async (
      who: string,
      gameId: string,
      body: unknown,
      key?: string
    ): Promise<Json> => {
      const answer = await call(
        who,
        'POST',
        `/games/${gameId}/reopen`,
        body,
        key
      )
      expect(answer.status, JSON.stringify(answer.body)).equals(200)
      return answer.body
    }
    const first = await send('scorer', id, confirmed, 'reopen-once-0001')
    expect(first.reopened).equals(true)
    const generation = (await row(id)).play_generation
    // Ended again since: the resend is told what it did, and does nothing.
    await endGame(id)
    expect(await send('scorer', id, confirmed, 'reopen-once-0001')).deep.equals(
      first
    )
    expect(await row(id)).includes({
      status: 'final',
      play_generation: generation
    })
    expect(await audits(id)).has.length(1)

    const both = world.ids.importedFinal
    const shown = await confirmedOf(both)
    const answers = await Promise.all([
      send('scorer', both, shown, 'reopen-both-0001'),
      send('all', both, shown, 'reopen-both-0002')
    ])
    expect(answers.map(answer => answer.reopened)).has.members([true, false])
    for (const answer of answers)
      expect(answer).includes({
        status: 'inProgress',
        generation: shown.generation + 1
      })
    expect(await archives(both)).has.length(1)
    expect(await audits(both)).has.length(1)
  })

  it('E9: counts an import’s turns at bat, not the plays it stores that are none', async function () {
    const id = world.ids.importedFinal
    const turns = (await scheduling('scorer', id)).reopen!
    // Each play but the entry that closes an ended game.
    expect(turns).deep.equals({
      effect: 'deletePlays',
      atBats: 21,
      innings: 3
    })
    expect(await plays(id)).length(22)
    const last = (await readPlays(f.h.db, id)).at(-1)!
    const gumbo = last.gumbo as GumboPlay
    const { battingTeamId, source } = await f.h.db
      .selectFrom('events')
      .select(['battingTeamId', 'source'])
      .where('id', '=', last.id)
      .executeTakeFirstOrThrow()
    const others = [
      'pitching_substitution',
      'defensive_switch',
      'game_advisory',
      'score_correction'
    ]
    for (const [index, eventType] of others.entries())
      await f.h.db
        .insertInto('events')
        .values({
          id: makeId('event'),
          gameId: id,
          battingTeamId,
          source,
          gumbo: {
            ...gumbo,
            about: { ...gumbo.about, atBatIndex: 900 + index, inning: 90 },
            result: { ...gumbo.result, eventType }
          }
        })
        .execute()
    expect((await scheduling('scorer', id)).reopen).deep.equals(turns)
    // Nothing but those: plays to delete, and no turn at bat among them.
    await f.h.db
      .deleteFrom('events')
      .where('gameId', '=', id)
      .where('atBatIndex', '<', 900)
      .execute()
    expect((await scheduling('scorer', id)).reopen).deep.equals({
      effect: 'deletePlays',
      atBats: 0,
      innings: 0
    })
  })

  it('E9: is offered to a scorer of a final game, as the reopen takes it', async function () {
    for (const [name, effect] of Object.entries(EFFECTS)) {
      const id = world.ids[name]
      const offers = await Promise.all(
        ['scorer', 'admin'].map(async who => (await scheduling(who, id)).reopen)
      )
      expect(offers[0], name).deep.equals(offers[1])
      expect(offers[0]?.effect, name).equals(effect)
      const stored = await plays(id)
      if (effect === 'scoreOnly')
        expect(offers[0], name).includes({ atBats: 0, innings: 0 })
      else if (name !== 'unpitchedFinal') {
        expect(offers[0]?.atBats, name).greaterThan(0)
        expect(offers[0]?.innings, name).equals(
          new Set(stored.map(play => play.about.inning)).size
        )
      }
      expect((await scheduling('coach', id)).reopen, name).equals(undefined)
      const shown = await gamePlaysDigest(f.h.db, await row(id))
      expect((await confirmedOf(id)).playsDigest, name).equals(shown)
      expect((await reopen(id)).reopened, name).equals(true)
      expect((await scheduling('scorer', id)).reopen, name).equals(undefined)
    }
    for (const id of [world.ids.inProgressGame, world.ids.scheduledGame])
      expect((await scheduling('scorer', id)).reopen).equals(undefined)

    await endGame(world.ids.recordedFinal)
    expect(
      (await scheduling('scorer', world.ids.recordedFinal)).reopen?.effect
    ).equals('undo')
    await ok('admin', 'POST', `/games/${world.ids.recordedFinal}/withdrawals`, {
      teamId: world.ids.awayTeam
    })
    expect((await scheduling('scorer', world.ids.recordedFinal)).reopen).equals(
      undefined
    )
  })

  it('E10: leaves a forfeit to whoever may undo it', async function () {
    for (const name of ['recordedFinal', 'importedFinal']) {
      const id = world.ids[name]
      const shown = await confirmedOf(id)
      await ok('admin', 'POST', `/games/${id}/forfeit`, {
        forfeitingTeamId: world.ids.awayTeam
      })
      const forfeited = await whole(id)
      for (const who of ['scorer', 'admin']) {
        expect((await scheduling(who, id)).reopen, name).equals(undefined)
        const answer = await call(who, 'POST', `/games/${id}/reopen`, shown)
        expect(answer.status, name).equals(409)
        expect(answer.body.message).equals(FORFEIT_STANDS)
      }
      expect(await whole(id), name).deep.equals(forfeited)

      await ok('admin', 'DELETE', `/games/${id}/forfeit`)
      expect((await row(id)).status, name).equals('final')
      expect(await confirmedOf(id), name).deep.equals(shown)
      expect((await reopen(id)).reopened, name).equals(true)
    }
  })

  it('E11: drops the recap, and ends to one only with plays to tell of', async function () {
    const recap = async (id: string): Promise<unknown> =>
      (await ok('member', 'GET', `/games/${id}/recap`)).status
    const rows = async (id: string): Promise<number> =>
      (
        await f.h.db
          .selectFrom('game_recaps')
          .select('game_id')
          .where('game_id', '=', id)
          .execute()
      ).length
    const { importedFinal, recordedFinal } = world.ids
    for (const id of [importedFinal, recordedFinal]) {
      expect(await recap(id)).equals('pending')
      expect(await rows(id)).equals(1)
      await reopen(id)
      expect(await rows(id)).equals(0)
      expect(await recap(id)).equals('absent')
      await endGame(id)
    }
    // Nothing but the score it carried was scored in it.
    expect(new Set(await eventTypes(importedFinal))).deep.equals(
      new Set(['score_correction', 'final_score'])
    )
    expect(await recap(importedFinal)).equals('absent')
    expect(await rows(importedFinal)).equals(0)
    expect(await rows(recordedFinal)).equals(1)
    expect(await recap(recordedFinal)).equals('pending')
  })

  /** Softball in the world's league, over Baseball's fielders and count. */
  const softball = async (rules: Json): Promise<void> => {
    await f.h.db
      .updateTable('leagues')
      .set({
        game_rules: JSON.stringify({
          set: 'ipride',
          fielders: 9,
          startCount: '0-0',
          ...rules
        })
      })
      .where('id', '=', world.ids.league)
      .execute()
  }
  const unlock = async (id: string): Promise<void> => {
    await f.h.db
      .updateTable('games')
      .set(RELEASED_LOCK)
      .where('id', '=', id)
      .execute()
  }

  it('E12: keeps the rules a game was scored under, whatever its league sets since', async function () {
    const { recordedFinal, importedFinal, scoreOnlyFinal, unpitchedFinal } =
      world.ids
    await softball({ homeRunLimit: 5 })
    for (const id of [recordedFinal, importedFinal, scoreOnlyFinal]) {
      await unlock(id)
      await lockGameRules(f.h.db, id, null)
    }
    await softball({ homeRunLimit: 2 })
    for (const id of [recordedFinal, importedFinal, scoreOnlyFinal]) {
      const { locked_rules: locked, locked_at: at } = await row(id)
      expect(locked).nested.include({ 'homeRunLimit.away': 5 })
      await reopen(id)
      expect((await row(id)).locked_rules).deep.equals(locked)
      const session = await scoring(id)
      expect(session.state.gameData.rules).deep.equals(locked)
      await score(session, STRIKE)
      session.close()
      expect(await row(id)).deep.include({
        locked_rules: locked,
        locked_at: at
      })
    }
    // Nothing was scored in it: its next first pitch locks the rules of then.
    await unlock(unpitchedFinal)
    await lockGameRules(f.h.db, unpitchedFinal, null)
    await reopen(unpitchedFinal)
    expect(await row(unpitchedFinal)).include({
      locked_rules: null,
      locked_at: null
    })
  })

  it('E13: asks for the limit a league leaves to game start before anything is scored on a carried score', async function () {
    await softball({ homeRunLimit: 5, betweenDivisions: 'choose' })
    const other = makeId('division')
    await f.h.db
      .insertInto('divisions')
      .values({
        id: other,
        league_id: world.ids.league,
        name: 'Demo Minors',
        year: 2027,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        game_rules: JSON.stringify({ homeRunLimit: 3 })
      })
      .execute()
    const rulesNow = async (id: string): Promise<Json> =>
      await ok('scorer', 'GET', `/games/${id}/rules`)
    for (const [id, held] of [
      [world.ids.scoreOnlyFinal, false],
      [world.ids.importedFinal, true]
    ] as const) {
      await unlock(id)
      await f.h.db
        .updateTable('games')
        .set({ cross_division_id: other })
        .where('id', '=', id)
        .execute()
      // A final may hold a lock made with the question still open.
      if (held) await lockGameRules(f.h.db, id, null)
      await reopen(id)
      const asked = await rulesNow(id)
      expect(asked).nested.include({
        locked: false,
        'rules.pending[0]': 'homeRuns'
      })
      const before = await scoring(id)
      expect(ruleChoicesError(before.state)).not.equals(undefined)
      before.close()

      await ok('scorer', 'PUT', `/games/${id}/rules/choices`, {
        homeRuns: 'lower'
      })
      const session = await scoring(id)
      expect(session.state.gameData.rules?.homeRunLimit).deep.equals({
        away: 3,
        home: 3
      })
      await score(session, STRIKE)
      session.close()
      expect(await rulesNow(id)).nested.include({
        locked: true,
        'rules.answer': 'lower'
      })
    }
  })

  it('writes all the plays it stores in one statement, and their tags in another', async function () {
    const proto = Client.prototype as unknown as {
      query: (...args: unknown[]) => unknown
    }
    const query = proto.query
    let writes: string[] = []
    proto.query = function (...args) {
      const [asked] = args as [string | { text?: string }]
      const text = typeof asked === 'string' ? asked : asked?.text
      const write = /^\s*(insert into|update) "?events\b/.exec(text ?? '')
      if (write != null) writes.push(write[1])
      return query.apply(this, args)
    }
    try {
      // Given its records again, and the score carried half by half.
      for (const game of ['convertedFinal', 'scoreOnlyFinal']) {
        writes = []
        await reopen(world.ids[game])
        expect(
          writes.filter(write => write === 'insert into'),
          game
        ).length(1)
        expect(
          writes.filter(write => write === 'update'),
          game
        ).length.most(1)
        expect((await plays(world.ids[game])).length).greaterThan(5)
      }
    } finally {
      proto.query = query
    }
  })

  it('answers a game that is not final as it stands', async function () {
    const id = world.ids.inProgressGame
    const before = await whole(id)
    expect(
      await ok('scorer', 'POST', `/games/${id}/reopen`, {
        effect: 'undo',
        playsDigest: '',
        generation: 0
      })
    ).deep.equals({
      status: 'inProgress',
      generation: (await row(id)).play_generation,
      reopened: false
    })
    expect(await whole(id)).deep.equals(before)
  })
})
