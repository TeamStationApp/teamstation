import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import type { ScoringSession } from '../../common/scoring/session'
import {
  type GameState,
  SELF_PITCH_ID,
  setupOf
} from '../../common/scoring/state'
import { gameStatLines } from '../../server/stats/gumboStats'
import { gameFixture } from '../../test/gameFixture'
import { fieldServer, memoryStorage } from '../../test/offlineFieldServer'
import { scoringRoster } from '../../test/scoringSession'
import { softballGame } from '../../test/softballRules'
import {
  testSqliteExecutor,
  testSqliteReady
} from '../../test/testSqliteExecutor'
import {
  cacheFileName,
  openCacheStore,
  type SqlExecutor
} from '../sync/cacheStore'
import { CachingClient } from '../sync/cachingClient'
import { assignDefender, assignSelfPitch } from './currentSetup'
import { ServerScoringSource } from './scoringSource'
import { ServerClock } from './serverClock'

/**
 * A team that pitches to itself, scored on the app's own outbox with no
 * connection: chosen, a run walked in, undone and scored again, the game
 * reopened from the phone's copy, a player put back at P, and all of it saved
 * in order once the server answers.
 */
const RULES = softballGame({ homeRunLimit: 1 })

describe('a team pitching to itself, scored with no connection', function () {
  let dir: string
  const executors: SqlExecutor[] = []

  before(async function () {
    await testSqliteReady()
    dir = mkdtempSync(join(tmpdir(), 'teamstation-self-pitch-'))
  })
  after(async function () {
    for (const executor of executors) await executor.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('is chosen, scored, undone, reopened and ended, then saved in order', async function () {
    const net = fieldServer({ plays: [], currentPlay: null })
    const client = new CachingClient({
      baseUrl: 'http://x/api/v1',
      token: 'token-1',
      // The server's game, under rules that let a team pitch to itself.
      fetch: async (url: unknown, init?: RequestInit) => {
        const answer = await net.fetch(url as string, init)
        if (!String(url).endsWith('/games/g1') || !answer.ok) return answer
        const detail = (await answer.json()) as object
        return new Response(JSON.stringify({ ...detail, rules: RULES }))
      },
      openCache: async (userId, apiBaseUrl) => {
        const executor = testSqliteExecutor(
          join(dir, cacheFileName(userId, apiBaseUrl))
        )
        executors.push(executor)
        return await openCacheStore(executor)
      },
      outbox: { setTimer: () => 0, clearTimer: () => undefined }
    })
    client.openFor('usr_scorer')
    const source = new ServerScoringSource(
      client,
      new ServerClock(async () => await client.serverTime(), memoryStorage())
    )
    const open = async (): Promise<ScoringSession> =>
      await source.open(
        await client.game('g1'),
        scoringRoster(1),
        scoringRoster(10),
        undefined,
        { storedFirst: true }
      )
    const pitcher = (state: GameState): number | null | undefined =>
      state.liveData.boxscore.teams.home.defense.P
    const runs = (state: GameState): number =>
      state.liveData.linescore.teams.away.runs
    /** The scoring screen's own change of the lineup. */
    const roster = (game: ScoringSession, draft: GameState): void => {
      expect(
        game.apply({
          type: 'lineup',
          kind: 'roster',
          side: 'home',
          setup: setupOf(draft)
        }).problems
      ).deep.equals([])
    }
    const ball = (game: ScoringSession): void => {
      expect(game.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    }

    const game = await open()
    const player = 10
    roster(game, assignDefender(game.state, 'P', player))
    await game.flush()
    await client.drainOutbox()
    const sent = net.posts.length

    net.offline = true
    roster(game, assignSelfPitch(game.state))
    expect(pitcher(game.state)).equals(SELF_PITCH_ID)
    // iPride's count starts at one ball: three make a walk, and one is in.
    for (let pitch = 0; pitch < 12; pitch++) ball(game)
    expect(runs(game.state)).equals(1)
    expect(game.undo().problems).deep.equals([])
    expect(runs(game.state)).equals(0)
    expect(pitcher(game.state)).equals(SELF_PITCH_ID)
    ball(game)
    expect(runs(game.state)).equals(1)
    await game.flush()

    // From the phone's own copy, with the team still pitching.
    const again = await open()
    expect(client.offline).equals(true)
    expect(runs(again.state)).equals(1)
    expect(pitcher(again.state)).equals(SELF_PITCH_ID)
    roster(again, assignDefender(again.state, 'P', player))
    expect(pitcher(again.state)).equals(player)
    ball(again)
    await again.flush()
    expect(net.posts).has.length(sent)

    net.offline = false
    client.wakeOutbox(true)
    await client.drainOutbox()
    expect((await client.outboxSummary()).games.g1).equals(undefined)
    const ids = net.posts
      .slice(sent)
      .map(
        post => (post.body.scoringMutation as { id: string } | undefined)?.id
      )
    expect(ids.length).greaterThan(0)
    expect(new Set(ids).size, 'each save lands once').equals(ids.length)

    // What the server holds, read by somebody else.
    const { plays } = await client.gameEvents('g1')
    const lines = gameStatLines(
      plays,
      {
        homeTeamId: gameFixture.homeTeamId,
        awayTeamId: gameFixture.awayTeamId
      },
      new Set(Array.from({ length: 18 }, (_, index) => index + 1))
    )
    if (lines.kind !== 'lines') throw new Error(lines.detail)
    expect(lines.teamLines).has.length(1)
    expect(lines.teamLines![0]).includes({
      teamId: gameFixture.homeTeamId,
      pitch_r: 1
    })
    for (const line of lines.lines) expect(line.pitch_r ?? 0).equals(0)
  })
})
