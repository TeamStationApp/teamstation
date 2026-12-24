import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'

import {
  addGame,
  addPerson,
  addTeam,
  type Person,
  scratchDatabase
} from '../../test/scoreboardKit'
import type { Database } from '../db/database'
import { storeLegacyGame } from '../dev/legacyGame'
import { jsonBody } from '../jsonBody'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { eventRoutes } from '../routes/events'

/**
 * `PATCH /games/:gameId/events` once put each play's events, with their
 * times, on a game an outside scorer's import stored without them. It writes
 * nothing now: imports send their plays, timed, through import API v1.
 */

const START = Date.parse('2026-10-04T19:07:00.000Z')
const at = (seconds: number): string =>
  new Date(START + seconds * 1000).toISOString()

function play(index: number, away: number, home: number): unknown {
  return {
    about: {
      atBatIndex: index,
      inning: 1,
      halfInning: index === 0 ? 'top' : 'bottom',
      isScoringPlay: false,
      startTime: at(index * 60)
    },
    count: { outs: 1 },
    result: {
      eventType: 'single',
      awayScore: away,
      homeScore: home,
      description: 'A single'
    }
  }
}

function pitch(seconds: number, code = 'B'): Record<string, unknown> {
  return {
    type: 'pitch',
    isPitch: true,
    startTime: at(seconds),
    description: 'Ball',
    details: {
      call: { code, description: 'Ball' },
      code,
      description: 'Ball',
      isInPlay: false,
      isStrike: false,
      isBall: true,
      isOut: false,
      hasReview: false
    },
    count: { balls: 1, strikes: 0, outs: 0 }
  }
}

describe('adding events to stored plays', function () {
  this.timeout(60000)

  let db: Kysely<Database>
  let drop: () => Promise<void>
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  let admin: Person
  let home = ''
  let away = ''

  before(async function () {
    ;({ db, drop } = await scratchDatabase('play_event_times'))
    home = await addTeam(db, 'Pioneers')
    away = await addTeam(db, 'Visitors')
    admin = await addPerson(db, 'admin', { isAdmin: true })
    // Node administration asks for an account that may sign in.
    await db
      .updateTable('users')
      .set({ login_enabled: true })
      .where('id', '=', admin.userId)
      .execute()
    const app = express()
    app.use(jsonBody)
    app.use(withActor(db))
    app.use(
      '/api/v1',
      eventRoutes(db, {
        onGameWritten: gameId => {
          announced.push(gameId)
        }
      })
    )
    app.use(errorHandler)
    server = app.listen(0)
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })

  after(async function () {
    await new Promise<void>(resolve => {
      if (server == null) resolve()
      else
        server.close(() => {
          resolve()
        })
    })
    await drop()
  })

  /** The games whose board timeline the route announced, in order. */
  const announced: string[] = []

  /**
   * A final game an outside scorer's import stored before import API v1,
   * with two plays and no events.
   */
  async function legacyGame(): Promise<string> {
    const gameId = await addGame(db, {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date(START)
    })
    await storeLegacyGame(db, gameId, {
      plays: [play(0, 0, 0), play(1, 0, 1)],
      source: { system: 'outside' }
    })
    return gameId
  }

  async function put(
    gameId: string,
    body: unknown,
    who: Person = admin
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await fetch(`${base}/games/${gameId}/events`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${who.token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(body)
    })
    return {
      status: res.status,
      body: (await res.json()) as Record<string, unknown>
    }
  }

  async function stored(gameId: string): Promise<unknown> {
    return {
      plays: await db
        .selectFrom('events')
        .select([
          'atBatIndex',
          'eventType',
          'startTime',
          'endTime',
          'awayScore',
          'homeScore',
          'source',
          'hidden',
          'gumbo'
        ])
        .where('gameId', '=', gameId)
        .orderBy('atBatIndex')
        .execute(),
      game: await db
        .selectFrom('games')
        .select(['status', 'scoringOwner', 'away_score', 'home_score'])
        .where('id', '=', gameId)
        .executeTakeFirstOrThrow(),
      stats: await db
        .selectFrom('game_player_stats')
        .selectAll()
        .where('game_id', '=', gameId)
        .execute()
    }
  }

  it('refuses a game TeamStation scores', async function () {
    const gameId = await legacyGame()
    await db
      .updateTable('games')
      .set({ scoringOwner: 'teamstation' })
      .where('id', '=', gameId)
      .execute()
    const before = await stored(gameId)
    const answer = await put(gameId, {
      plays: [{ atBatIndex: 0, playEvents: [pitch(1)] }]
    })
    expect(answer.status).equals(409)
    expect(await stored(gameId)).deep.equals(before)
  })

  it('answers a stored legacy game that imports use import API v1, and writes nothing', async function () {
    const gameId = await legacyGame()
    const before = await stored(gameId)
    announced.length = 0
    const answer = await put(gameId, {
      plays: [{ atBatIndex: 0, playEvents: [pitch(1)] }]
    })
    expect(answer).deep.equals({
      status: 400,
      body: { code: 'badRequest', message: 'imports use /api/import/v1' }
    })
    expect(await stored(gameId)).deep.equals(before)
    expect(announced).deep.equals([])
  })

  it('says a game that is not there is not found', async function () {
    const answer = await put('gam_play_event_times_missing', {
      plays: [{ atBatIndex: 0, playEvents: [pitch(1)] }]
    })
    expect(answer.status).equals(404)
  })
})
