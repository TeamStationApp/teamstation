import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'

import {
  asGameRulesForGame,
  BASEBALL_GAME_RULES
} from '../../common/gameRules/forGame'
import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'
import { makeId } from '../../common/ids'
import {
  type SaveChange,
  ScoringSession,
  type SessionContext,
  type StoredGame
} from '../../common/scoring/session'
import { foldsLikeBaseball } from '../../common/servedGameRules'
import {
  addGame,
  addPerson,
  addScorableTeams,
  type Person,
  scratchDatabase
} from '../../test/scoreboardKit'
import { USER_API_KEY_PREFIX } from '../auth/sessions'
import { hashToken, makeToken } from '../auth/tokens'
import type { Database } from '../db/database'
import { jsonBody } from '../jsonBody'
import type { MediaContext } from '../media/mediaContext'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { eventRoutes } from '../routes/events'
import { teamRoutes } from '../routes/teams'
import { RULES_UPDATE_MESSAGE } from './gate'
import { loadGameRules } from './loadGameRules'

type Context = Pick<SessionContext, 'teams' | 'setup'>

/**
 * The body of a game's first pitch as the app posts it, built by a session
 * folding on Baseball, as an app that knows no rules does. It carries no
 * rules, as a 2.0 app's save does not.
 */
async function firstPitchBody(
  gameId: string,
  context: Context
): Promise<Record<string, unknown>> {
  let saved: SaveChange | undefined
  const empty: StoredGame = { plays: [], currentPlay: null }
  const session = await ScoringSession.open(
    {
      load: async () => empty,
      save: async (_id, change) => {
        saved = change
        return {
          plays: [],
          currentPlay: change.currentPlay ?? null,
          scoringMutation: change.scoringMutation
        }
      }
    },
    gameId,
    { gamePk: gameId, rules: BASEBALL_GAME_RULES, ...context },
    { setTimer: () => null, clearTimer: () => undefined }
  )
  expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
  await session.flush()
  if (saved == null) throw new Error('The pitch was not saved')
  const {
    names: _names,
    deviceLineupRecovery: _recovery,
    rules: _rules,
    ...change
  } = saved
  return { ...change, mode: 'live', source: { system: 'teamstation' } }
}

describe('the rules gate for an app that does not know the rules', function () {
  this.timeout(120000)
  let db: Kysely<Database>, drop: () => Promise<void>, server: Server
  let base = ''
  let scorer: Person
  let leagueScorer: Person
  let apiKey = ''
  let context: Context
  let leagueContext: Context
  /** A game whose own rules are iPride C. */
  let ipride = ''
  /** A Baseball game between the same teams. */
  let baseball = ''
  const leagueId = makeId('league')

  before(async () => {
    ;({ db, drop } = await scratchDatabase('rules_gate'))
    context = await addScorableTeams(db, { away: 'Herons', home: 'Owls' })
    scorer = await addPerson(db, 'gate-scorer', {
      owns: context.teams.home.id
    })
    const at = new Date('2026-05-01T18:00:00Z')
    ipride = await addGame(db, {
      homeTeamId: context.teams.home.id,
      awayTeamId: context.teams.away.id,
      startAt: at
    })
    await db
      .updateTable('games')
      .set({ game_rules: JSON.stringify({ preset: 'ipride.C' }) })
      .where('id', '=', ipride)
      .execute()
    baseball = await addGame(db, {
      homeTeamId: context.teams.home.id,
      awayTeamId: context.teams.away.id,
      startAt: at
    })
    // Two teams of a league that plays iPride C, for the league's rules.
    leagueContext = await addScorableTeams(db, {
      away: 'Wrens',
      home: 'Larks'
    })
    leagueScorer = await addPerson(db, 'league-scorer', {
      owns: leagueContext.teams.home.id
    })
    await db
      .insertInto('leagues')
      .values({
        id: leagueId,
        name: 'Rules League',
        game_rules: JSON.stringify({ preset: 'ipride.C' })
      })
      .execute()
    await db
      .updateTable('teams')
      .set({ league_id: leagueId })
      .where('id', 'in', [
        leagueContext.teams.home.id,
        leagueContext.teams.away.id
      ])
      .execute()
    apiKey = `${USER_API_KEY_PREFIX}${makeToken()}`
    await db
      .insertInto('user_api_keys')
      .values({
        id: makeId('userApiKey'),
        user_id: scorer.userId,
        name: 'Rules reader',
        token_hash: hashToken(apiKey),
        secret_sealed: 'unused-test-seal',
        permissions: ['gameEvents:read']
      })
      .execute()
    const app = express()
    app.use(jsonBody)
    app.use(withActor(db))
    app.use('/api/v1', eventRoutes(db))
    app.use('/api/v1', teamRoutes(db, Object.create(null) as MediaContext))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })
  after(async () => {
    server?.closeAllConnections()
    server?.close()
    await drop?.()
  })

  const headers = (
    token: string,
    protocol: number | undefined
  ): Record<string, string> => ({
    authorization: `Bearer ${token}`,
    ...(protocol == null ? {} : { [PROTOCOL_HEADER]: String(protocol) })
  })
  const read = async (
    path: string,
    protocol: number | undefined,
    token = scorer.token
  ): Promise<Response> =>
    await fetch(base + path, { headers: headers(token, protocol) })
  const post = async (
    gameId: string,
    body: Record<string, unknown>,
    protocol: number | undefined,
    token = scorer.token
  ): Promise<Response> =>
    await fetch(`${base}/games/${gameId}/events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...headers(token, protocol)
      },
      body: JSON.stringify(body)
    })
  /** Expects the 503 an older app reads as its update screen. */
  const updateRequired = async (response: Response): Promise<void> => {
    const answer = (await response.json()) as unknown
    expect(response.status, JSON.stringify(answer)).equals(503)
    expect(answer).deep.include({
      code: 'unavailable',
      message: RULES_UPDATE_MESSAGE,
      details: { reason: 'updateRequired' }
    })
  }
  const lockOf = async (
    gameId: string
  ): Promise<{
    locked_rules: unknown
    locked_at: Date | null
    currentPlay: unknown
    updated_at: Date
  }> =>
    await db
      .selectFrom('games')
      .select(['locked_rules', 'locked_at', 'currentPlay', 'updated_at'])
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()

  it('answers a person’s app below 9 updateRequired at the plays of a game whose rules are iPride, and serves 9, a key and a Baseball game', async () => {
    const events = `/games/${ipride}/events`
    await updateRequired(await read(events, 8))
    // No protocol at all is refused first as an outdated replay, before the
    // game or its rules are read.
    const unnamed = await read(events, undefined)
    expect(unnamed.status).equals(503)
    expect(await unnamed.json()).deep.include({
      details: { reason: 'replayOutdated' }
    })
    expect((await read(events, GAME_SOCKET_PROTOCOL)).status).equals(200)
    expect((await read(events, 8, apiKey)).status).equals(200)
    expect((await read(`/games/${baseball}/events`, 8)).status).equals(200)
  })

  it('refuses a person’s first pitch below 9 before any write, so nothing locks, refuses it at 9 without rules, and takes it at 9 with the game’s', async () => {
    const body = await firstPitchBody(ipride, context)
    const before = await lockOf(ipride)
    expect(before.locked_rules).equals(null)
    await updateRequired(await post(ipride, body, 8))
    expect(await lockOf(ipride)).deep.equals(before)

    // At 9 the app posts the rules it folded with: one that posts none
    // folded as Baseball, and is refused with the game's rules to fold again
    // under, before any write.
    const served = await loadGameRules(db, ipride)
    const unruled = await post(ipride, body, GAME_SOCKET_PROTOCOL)
    const refusal = (await unruled.json()) as Record<string, unknown>
    expect(unruled.status, JSON.stringify(refusal)).equals(409)
    expect(refusal).deep.include({
      code: 'conflict',
      details: {
        stale: true,
        reason: 'rulesChanged',
        rules: JSON.parse(JSON.stringify(served))
      }
    })
    expect(await lockOf(ipride)).deep.equals(before)

    const taken = await post(
      ipride,
      { ...body, rules: served },
      GAME_SOCKET_PROTOCOL
    )
    expect(taken.status, JSON.stringify(await taken.json())).equals(200)
    const locked = await lockOf(ipride)
    expect(locked.locked_at).not.equals(null)
    expect(asGameRulesForGame(locked.locked_rules)?.presetId).equals('ipride.C')

    // A Baseball game takes the same post at 8, rules and all, and locks
    // Baseball: a post without rules is accepted as before.
    const plain = await post(
      baseball,
      await firstPitchBody(baseball, context),
      8
    )
    expect(plain.status, JSON.stringify(await plain.json())).equals(200)
    const rules = asGameRulesForGame((await lockOf(baseball)).locked_rules)
    expect(rules).not.equals(null)
    expect(foldsLikeBaseball(rules!)).equals(true)
  })

  it('answers the playback box score of a scored iPride game updateRequired below 9, and serves 9, a key, the board and a Baseball game', async () => {
    const playback = `/games/${ipride}/box-score?view=playback`
    await updateRequired(await read(playback, 8))
    for (const response of [
      await read(playback, GAME_SOCKET_PROTOCOL),
      await read(playback, 8, apiKey)
    ]) {
      const answer = (await response.json()) as { source?: unknown }
      expect(response.status, JSON.stringify(answer)).equals(200)
      expect(answer).to.have.property('source')
    }
    expect(
      (await read(`/games/${ipride}/box-score?view=board`, 8)).status
    ).equals(200)
    expect(
      (await read(`/games/${baseball}/box-score?view=playback`, 8)).status
    ).equals(200)
  })

  it('serves an app below 8 the plays of a game whose division overrides only tiesAllowed, or only forfeitScore, as a Baseball game, and still answers updateRequired for ballsForWalk', async () => {
    const at = new Date('2026-05-03T18:00:00Z')
    const gameIn = async (
      overrides: Record<string, unknown>
    ): Promise<string> => {
      const divisionId = makeId('division')
      await db
        .insertInto('divisions')
        .values({
          id: divisionId,
          name: `Override ${Object.keys(overrides).join(' ')}`,
          year: 2026,
          starts_on: '2026-03-01',
          ends_on: '2026-09-30',
          game_rules: JSON.stringify({ overrides })
        })
        .execute()
      const gameId = await addGame(db, {
        homeTeamId: context.teams.home.id,
        awayTeamId: context.teams.away.id,
        startAt: at
      })
      await db
        .updateTable('games')
        .set({ division_id: divisionId })
        .where('id', '=', gameId)
        .execute()
      return gameId
    }
    const noTies = await gameIn({ tiesAllowed: false })
    expect((await loadGameRules(db, noTies)).rules.tiesAllowed).equals(false)
    const sevenNothing = await gameIn({
      forfeitScore: { winner: 7, loser: 0 }
    })
    expect(
      (await loadGameRules(db, sevenNothing)).rules.forfeitScore
    ).deep.equals({ winner: 7, loser: 0 })
    for (const gameId of [noTies, sevenNothing]) {
      const response = await read(`/games/${gameId}/events`, 7)
      expect(response.status, gameId).equals(200)
    }
    const threeBalls = await gameIn({ ballsForWalk: 3 })
    expect((await loadGameRules(db, threeBalls)).rules.ballsForWalk).equals(3)
    await updateRequired(await read(`/games/${threeBalls}/events`, 7))
  })

  it('decides by the locked rules once locked, and by the live resolution before', async () => {
    const home = leagueContext.teams.home.id
    const away = leagueContext.teams.away.id
    const at = new Date('2026-05-02T18:00:00Z')
    const scored = await addGame(db, {
      homeTeamId: home,
      awayTeamId: away,
      startAt: at
    })
    const unscored = await addGame(db, {
      homeTeamId: home,
      awayTeamId: away,
      startAt: at
    })
    const pitched = await post(
      scored,
      {
        ...(await firstPitchBody(scored, leagueContext)),
        rules: await loadGameRules(db, scored)
      },
      GAME_SOCKET_PROTOCOL,
      leagueScorer.token
    )
    expect(pitched.status, JSON.stringify(await pitched.json())).equals(200)
    expect((await loadGameRules(db, scored)).presetId).equals('ipride.C')
    await updateRequired(
      await read(`/games/${unscored}/events`, 8, leagueScorer.token)
    )
    // The league moves to Baseball: the scored game keeps its locked rules.
    await db
      .updateTable('leagues')
      .set({ game_rules: null })
      .where('id', '=', leagueId)
      .execute()
    await updateRequired(
      await read(`/games/${scored}/events`, 8, leagueScorer.token)
    )
    expect(
      (await read(`/games/${unscored}/events`, 8, leagueScorer.token)).status
    ).equals(200)
  })
})
