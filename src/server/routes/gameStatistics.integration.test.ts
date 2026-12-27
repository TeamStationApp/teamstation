import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'

import { readTvStatistics, statisticsAt } from '../../app/tv/replayStatistics'
import { TeamStationClient } from '../../common/api'
import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'
import { statisticsForCount } from '../../common/gameStatistics'
import { makeId } from '../../common/ids'
import { replayBoxScore } from '../../common/replay/replayBoxScore'
import {
  readReplaySource,
  replaySourceOf
} from '../../common/replay/replaySource'
import {
  SCORING_FEATURES,
  type ScoringAction
} from '../../common/scoring/actions'
import { SCORING_FEATURE_HEADER } from '../../common/scoring/teamRecord'
import { importScored, rosterSetup } from '../../test/importScored'
import { REPLAY_TEAMS } from '../../test/replayGameFixture'
import {
  addGame,
  addPerson,
  addScorableTeams,
  addTeam,
  type Person,
  scoreDirectly,
  scratchDatabase
} from '../../test/scoreboardKit'
import { USER_API_KEY_PREFIX } from '../auth/sessions'
import { hashToken, makeToken } from '../auth/tokens'
import type { Database } from '../db/database'
import { storeLegacyGame } from '../dev/legacyGame'
import { seedReplay } from '../dev/replaySeed'
import type { MediaContext } from '../media/mediaContext'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import type { ScoreboardStore } from '../scoreboard/scoreboardStore'
import { eventRoutes } from './events'
import { scoreboardRoutes } from './scoreboard'
import { teamRoutes } from './teams'

describe('unified box-score HTTP resource', function () {
  this.timeout(60000)
  let db: Kysely<Database>, drop: () => Promise<void>, server: Server
  let owner: Person,
    stranger: Person,
    gameId: string,
    legacyId: string,
    base: string,
    client: TeamStationClient,
    context: Awaited<ReturnType<typeof addScorableTeams>>
  const epoch = Date.parse('2026-01-01T12:00:00Z')
  // Two home runs in the top of the first, each play's actions taken at
  // its own moment: ten and twenty seconds in.
  const homeRun: ScoringAction[] = [
    { type: 'ballInPlay', contact: 'swing' },
    { type: 'result', eventType: 'home_run' },
    { type: 'gameFlow', kind: 'closePlay' }
  ]
  const importHomeRuns = async (
    count: number
  ): ReturnType<typeof importScored> =>
    await importScored(
      db,
      gameId,
      context,
      Array.from({ length: count }, () => homeRun).flat(),
      i =>
        new Date(
          epoch + (Math.floor(i / homeRun.length) + 1) * 10000
        ).toISOString(),
      { system: 'statsImporter', eventId: 'unified-statistics' }
    )
  before(async () => {
    ;({ db, drop } = await scratchDatabase('unified_statistics'))
    context = await addScorableTeams(db, { home: 'Owls', away: 'Herons' })
    await rosterSetup(db, context)
    const home = context.teams.home.id
    const away = context.teams.away.id
    owner = await addPerson(db, 'owner', { owns: home })
    stranger = await addPerson(db, 'stranger')
    gameId = await addGame(db, {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date(epoch)
    })
    await importHomeRuns(2)
    // A game the importer stored before import v1: its plays' inning scores
    // and no players.
    legacyId = await addGame(db, {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date(epoch)
    })
    await storeLegacyGame(db, legacyId, {
      mode: 'replace',
      source: { system: 'external' },
      plays: [0, 1].map(index => ({
        about: {
          atBatIndex: index,
          inning: 1,
          halfInning: 'top',
          endTime: new Date(epoch + (index + 1) * 10000).toISOString()
        },
        result: { eventType: 'single', awayScore: index + 1, homeScore: 0 }
      }))
    })
    const app = express()
    app.use(withActor(db))
    app.use('/api/v1', eventRoutes(db))
    app.use('/api/v1', teamRoutes(db, Object.create(null) as MediaContext))
    app.use(
      '/api/v1',
      scoreboardRoutes(db, Object.create(null) as ScoreboardStore)
    )
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
    client = new TeamStationClient({ baseUrl: base, token: owner.token })
  })
  after(async () => {
    server?.closeAllConnections()
    server?.close()
    await drop?.()
  })
  const get = async (
    path: string,
    token: string | undefined = owner.token,
    protocol: string | null = String(GAME_SOCKET_PROTOCOL)
  ): Promise<Response> =>
    await fetch(base + path, {
      headers: {
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...(protocol == null ? {} : { [PROTOCOL_HEADER]: protocol })
      }
    })
  /** An API key and a machine token of this person's. */
  const addReaders = async (
    userId: string
  ): Promise<{ apiKey: string; machine: string }> => {
    const apiKey = `${USER_API_KEY_PREFIX}${makeToken()}`
    const machine = makeToken()
    await db
      .insertInto('user_api_keys')
      .values({
        id: makeId('userApiKey'),
        user_id: userId,
        name: 'Replay reader',
        token_hash: hashToken(apiKey),
        secret_sealed: 'unused-test-seal',
        permissions: ['gameEvents:read']
      })
      .execute()
    await db
      .insertInto('api_tokens')
      .values({
        id: makeId('apiToken'),
        user_id: userId,
        label: 'Replay reader',
        token_hash: hashToken(machine)
      })
      .execute()
    return { apiKey, machine }
  }
  it("serves an imported game's inning scores and boxes from its records", async () => {
    const answer = await client.gameStatistics(gameId)
    expect(answer.line.steps.map(step => step.line.away.r)).deep.equals([1, 2])
    expect(answer.boxes.every(step => step.box !== null)).equals(true)
    expect(answer.source.plays).length(2)
    expect(
      answer.source.plays.every(play => play.teamStation !== undefined)
    ).equals(true)
    console.log('$ GET /games/<imported-game>/box-score?view=playback')
    console.log(
      JSON.stringify({
        lines: answer.line.steps.map(s => s.line.away.r),
        boxes: answer.boxes.length
      })
    )
  })
  it("serves a legacy import's inning scores even when player details are incomplete", async () => {
    const answer = await client.gameStatistics(legacyId)
    expect(answer.line.steps.map(step => step.line.away.r)).deep.equals([1, 2])
    expect(answer.boxes.every(step => step.box === null)).equals(true)
    expect(answer.boxes[0].message).includes('incomplete')
    expect(answer.source.plays).length(2)
    expect(
      answer.source.plays.every(play => play.teamStation === undefined)
    ).equals(true)
  })
  it('keeps aliases and canonical time windows equivalent without leaking future scores', async () => {
    const at = epoch + 15000
    const answer = await client.gameStatistics(gameId, { at: at + 0.75 })
    expect(answer.line.steps).length(1)
    expect(answer.line.steps[0].line.away.r).equals(1)
    const legacy = await (
      await get(`/games/${gameId}/line-score?at=${at}`)
    ).json()
    expect(answer.line).deep.equals(legacy)
    expect(await client.lineScore(gameId, { at: at + 0.75 })).deep.equals(
      legacy
    )
    expect(
      await client.scoreboardTimeline(gameId, { fromMs: at + 0.75 })
    ).deep.equals((await client.gameStatistics(gameId, { fromMs: at })).board)
    const board = await (
      await get(`/games/${gameId}/scoreboard-timeline`)
    ).json()
    expect((await client.gameStatistics(gameId)).board).deep.equals(board)
    expect(
      (await client.gameStatistics(gameId, { at: epoch })).line.steps
    ).deep.equals([])
    const latest = await client.gameStatistics(gameId, {
      fromMs: epoch + 15000.75,
      toMs: epoch + 19999.25
    })
    expect(latest.line.steps.map(s => s.line.away.r)).deep.equals([1, 2])
  })
  it('preserves the default totals contract and checks historical parameters', async () => {
    const totals = await client.boxScore(gameId)
    expect(totals).has.keys('batting', 'pitching', 'stats')
    for (const query of [
      'view=unknown',
      'at=1',
      'view=playback&at=-1',
      'view=playback&at=1&at=2',
      'view=playback&from=20&to=10'
    ])
      expect(
        (await get(`/games/${gameId}/box-score?${query}`)).status,
        query
      ).equals(400)
  })
  it('keeps all consumers on the same native revision and refreshes corrections and names', async () => {
    const context = await addScorableTeams(db, {
      away: 'Visitors',
      home: 'Hosts'
    })
    const actor = await addPerson(db, 'scorer', { owns: context.teams.home.id })
    const id = await addGame(db, {
      awayTeamId: context.teams.away.id,
      homeTeamId: context.teams.home.id,
      startAt: new Date(epoch)
    })
    const reader = new TeamStationClient({ baseUrl: base, token: actor.token })
    await scoreDirectly(db, id, context, [{ type: 'pitch', call: 'B' }])
    const first = await reader.gameStatistics(id)
    const [tv, replay] = await Promise.all([
      readTvStatistics(reader, id),
      readReplaySource(reader, id)
    ])
    // The TV reads its board and line score on their own: the same steps.
    const [board, line] = await Promise.all([
      reader.scoreboardTimeline(id),
      reader.lineScore(id)
    ])
    expect(board).deep.equals(first.board)
    expect(line).deep.equals(first.line)
    expect(statisticsAt(tv, Infinity).box).deep.equals(first.boxes.at(-1)?.box)
    const source = replaySourceOf(replay.game, replay.stored)!
    expect(
      statisticsForCount(replay.statistics, first.boxes.length)
    ).deep.equals(replayBoxScore(source.timeline.end))
    expect(first.initial?.away.batting.every(row => row.ab === 0)).equals(true)
    await scoreDirectly(db, id, context, [{ type: 'pitch', call: 'C' }])
    const changed = await reader.gameStatistics(id)
    expect(changed.version).not.equals(first.version)
    expect(changed.boxes.length).greaterThan(first.boxes.length)
    expect(
      statisticsAt(await readTvStatistics(reader, id), first.boxes[0].at).box
    ).deep.equals(first.boxes[0].box)
    await db
      .updateTable('teams')
      .set({ name: 'Renamed Hosts' })
      .where('id', '=', context.teams.home.id)
      .execute()
    const renamed = await reader.gameStatistics(id)
    expect(renamed.version).not.equals(changed.version)
    expect(renamed.initial?.home.name).equals('Renamed Hosts')
    expect(renamed.line.teams.home).equals('Renamed Hosts')
    console.log(
      '$ native replay / TV / video: initial, playhead, refresh, team rename agree'
    )
  })

  it('requires runner-chain support for playback with current or filed runner-chain actions', async () => {
    const context = await addScorableTeams(db, {
      away: 'Visitors',
      home: 'Hosts'
    })
    const actor = await addPerson(db, 'scorer', { owns: context.teams.home.id })
    const id = await addGame(db, {
      awayTeamId: context.teams.away.id,
      homeTeamId: context.teams.home.id,
      startAt: new Date(epoch)
    })
    const read = async (view: string, features: string): Promise<Response> =>
      await fetch(`${base}/games/${id}/box-score?view=${view}`, {
        headers: {
          authorization: `Bearer ${actor.token}`,
          [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
          [SCORING_FEATURE_HEADER]: features
        }
      })
    const installed = 'deferred-lineups-v1,live-scoring-v1'
    const runner = context.setup.sides.away.battingOrder[1]
    await scoreDirectly(db, id, context, [
      { type: 'gameFlow', kind: 'placeRunner', runner, base: '1B' }
    ])
    expect((await read('playback', installed)).status).equals(200)
    await scoreDirectly(db, id, context, [
      {
        type: 'pitch',
        call: 'B',
        beforeAdvances: [{ reason: 'Steal', runners: [runner] }]
      },
      {
        type: 'runnerMovement',
        runner,
        to: '2B',
        reason: 'Steal',
        advanceEvent: 1
      }
    ])
    for (const filed of [false, true]) {
      if (filed)
        await scoreDirectly(db, id, context, [
          { type: 'pitch', call: 'C' },
          { type: 'pitch', call: 'C' },
          { type: 'pitch', call: 'C' },
          { type: 'gameFlow', kind: 'closePlay' }
        ])
      const old = await read('playback', installed)
      expect(old.status).equals(503)
      expect(JSON.stringify(await old.json())).includes('updateRequired')
      const supported = await read('playback', SCORING_FEATURES)
      expect(supported.status).equals(200)
      const { source } = await supported.json()
      expect(
        JSON.stringify(filed ? source.plays : source.currentPlay)
      ).includes('beforeAdvances')
      for (const projection of ['board', 'line'])
        expect((await read(projection, installed)).status).equals(200)
    }
  })

  it('replays a game with an override that keeps the runners to an API key and a machine, and asks a person’s older app to update', async () => {
    const context = await addScorableTeams(db, {
      away: 'Visitors',
      home: 'Hosts'
    })
    const actor = await addPerson(db, 'kept-bases-owner', {
      owns: context.teams.home.id
    })
    const id = await addGame(db, {
      awayTeamId: context.teams.away.id,
      homeTeamId: context.teams.home.id,
      startAt: new Date(epoch)
    })
    await scoreDirectly(db, id, context, [
      { type: 'pitch', call: 'B' },
      { type: 'gameFlow', kind: 'override', outs: 2, keepBases: true }
    ])
    const { apiKey, machine } = await addReaders(actor.userId)
    // No request here names a scoring feature.
    for (const token of [apiKey, machine]) {
      const playback = await get(
        `/games/${id}/box-score?view=playback`,
        token,
        null
      )
      expect(playback.status).equals(200)
      const { source } = await playback.json()
      expect(JSON.stringify(source)).includes('"keepBases":true')
      expect((await get(`/games/${id}/events`, token, null)).status).equals(409)
    }
    const refused = await get(
      `/games/${id}/box-score?view=playback`,
      actor.token
    )
    expect(refused.status).equals(503)
    expect(JSON.stringify(await refused.json())).includes('updateRequired')
    expect((await get(`/games/${id}/events`, actor.token)).status).equals(409)
    for (const view of ['board', 'line'])
      expect(
        (await get(`/games/${id}/box-score?view=${view}`, actor.token)).status,
        view
      ).equals(200)
  })

  it('requires protocol 7 for every replay', async () => {
    const context = await addScorableTeams(db, {
      away: 'Visitors',
      home: 'Hosts'
    })
    const actor = await addPerson(db, 'replay-owner', {
      owns: context.teams.home.id
    })
    const id = await addGame(db, {
      awayTeamId: context.teams.away.id,
      homeTeamId: context.teams.home.id,
      startAt: new Date(epoch)
    })
    const read = async (
      view: string,
      protocol?: number,
      game = id
    ): Promise<Response> =>
      await fetch(
        `${base}/games/${game}/${view === 'events' ? 'events' : `box-score?view=${view}`}`,
        {
          headers: {
            authorization: `Bearer ${actor.token}`,
            ...(protocol == null ? {} : { [PROTOCOL_HEADER]: String(protocol) })
          }
        }
      )
    // Not `updateRequired`: an older build reads kept games in the
    // background, and that reason would close its whole app.
    const refused = async (response: Response): Promise<void> => {
      expect(response.status).equals(503)
      expect(await response.json()).deep.equals({
        code: 'unavailable',
        message: 'Update TeamStation to replay this game.',
        details: { reason: 'replayOutdated' }
      })
    }
    // A game with no override actions at all: any older replay is refused.
    await scoreDirectly(db, id, context, [
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'C' }
    ])
    expect(GAME_SOCKET_PROTOCOL).equals(8)
    for (const protocol of [undefined, 3, 5, 6]) {
      await refused(await read('events', protocol))
      await refused(await read('playback', protocol))
    }
    expect((await read('events', 7)).status).equals(200)
    expect((await read('playback', 7)).status).equals(200)
    for (const view of ['board', 'line'])
      expect((await read(view, 3)).status, view).equals(200)
    // Refused before the game is read: a game that does not exist, or one
    // the reader cannot see, is refused the same, not 404 or 403.
    const unseen = await addGame(db, {
      awayTeamId: await addTeam(db, 'Elsewhere'),
      homeTeamId: await addTeam(db, 'Faraway'),
      startAt: new Date(epoch)
    })
    for (const game of ['gam_missing', unseen]) {
      await refused(await read('events', 6, game))
      await refused(await read('playback', 6, game))
    }
    expect((await read('playback', 7, 'gam_missing')).status).equals(404)
    expect((await read('playback', 7, unseen)).status).equals(403)
    // So is a game with override actions, as before.
    await scoreDirectly(db, id, context, [
      { type: 'pitch', call: 'B' },
      { type: 'gameFlow', kind: 'override', batterIndex: 0 }
    ])
    await refused(await read('events', 6))
    await refused(await read('playback', 6))
    expect((await read('events', 7)).status).equals(200)
    expect((await read('playback', 7)).status).equals(200)
    const { apiKey, machine } = await addReaders(actor.userId)
    for (const token of [apiKey, machine]) {
      for (const path of ['events', 'box-score?view=playback']) {
        // Exempt: no protocol header at all.
        const response = await get(`/games/${id}/${path}`, token, null)
        expect(response.status, path).equals(200)
        expect(JSON.stringify(await response.json())).includes('override')
      }
    }
    for (const view of ['board', 'line'])
      expect((await read(view, 3)).status).equals(200)
  })
  it('keeps inning lines and replay boxes in sync across imported and native plays', async () => {
    const seed = await seedReplay(db, {
      password: randomBytes(20).toString('hex')
    })
    const member = await addPerson(db, 'viewer', { owns: REPLAY_TEAMS.home.id })
    const reader = new TeamStationClient({ baseUrl: base, token: member.token })
    const id = seed.games.importedThenScored
    const { boxes } = await reader.gameStatistics(id)
    const line = await reader.lineScore(id)
    for (const step of boxes) {
      if (step !== boxes.findLast(item => item.at === step.at)) continue
      const shown = line.steps.findLast(item => item.at <= step.at)?.line
      if (shown === undefined || step.box === null)
        throw new Error(`Missing mixed-game line or player box at ${step.at}`)
      for (const side of ['away', 'home'] as const) {
        const box = step.box[side]
        expect(shown[side]).deep.equals({
          innings: box.innings,
          r: box.runs,
          h: box.hits,
          e: box.errors
        })
      }
    }
    expect(line.steps.at(-1)?.line.home).deep.equals({
      innings: [1, 2, null],
      r: 3,
      h: 3,
      e: 1
    })
  })
  it('replaces obsolete imported history on a correction', async () => {
    const before = await client.gameStatistics(gameId)
    // The importer sends the game again with its second home run taken
    // away.
    expect((await importHomeRuns(1)).removed).deep.equals([1])
    const after = await client.gameStatistics(gameId)
    expect(after.version).not.equals(before.version)
    expect(after.line.steps.map(step => step.line.away.r)).deep.equals([1])
    expect(after.boxes.length).lessThan(before.boxes.length)
    expect(after.source.plays).length(1)
  })
  it('enforces membership for every projection', async () => {
    for (const view of ['playback', 'line', 'board'])
      expect(
        (await get(`/games/${gameId}/box-score?view=${view}`, stranger.token))
          .status
      ).equals(403)
    expect(
      (await fetch(`${base}/games/${gameId}/box-score?view=playback`)).status
    ).equals(401)
    expect(
      (await get('/games/gam_missing/box-score?view=playback')).status
    ).equals(404)
  })
})
