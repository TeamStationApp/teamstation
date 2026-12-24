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
import {
  type GameStatistics,
  statisticsForCount
} from '../../common/gameStatistics'
import { asPostEventsBody } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import { replayBoxScore } from '../../common/replay/replayBoxScore'
import {
  readReplaySource,
  replaySourceOf
} from '../../common/replay/replaySource'
import {
  SCORING_FEATURE_HEADER,
  SCORING_FEATURES
} from '../../common/scoring/teamRecord'
import { REPLAY_TEAMS, TEN_FIELDER_RULES } from '../../test/replayGameFixture'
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
import { seedReplay } from '../dev/replaySeed'
import { postGamePlays } from '../events/postPlays'
import { writeLockedRules } from '../gameRules/lock'
import type { MediaContext } from '../media/mediaContext'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import type { ScoreboardStore } from '../scoreboard/scoreboardStore'
import { playbackBuilds } from '../scoring/sharedStatistics'
import { eventRoutes } from './events'
import { scoreboardRoutes } from './scoreboard'
import { teamRoutes } from './teams'

describe('unified box-score HTTP resource', function () {
  this.timeout(60000)
  let db: Kysely<Database>, drop: () => Promise<void>, server: Server
  let owner: Person,
    stranger: Person,
    gameId: string,
    base: string,
    client: TeamStationClient
  const epoch = Date.parse('2026-01-01T12:00:00Z')
  before(async () => {
    ;({ db, drop } = await scratchDatabase('unified_statistics'))
    const home = await addTeam(db, 'Owls')
    const away = await addTeam(db, 'Herons')
    owner = await addPerson(db, 'owner', { owns: home })
    stranger = await addPerson(db, 'stranger')
    gameId = await addGame(db, {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date(epoch)
    })
    await postGamePlays(
      db,
      gameId,
      asPostEventsBody({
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
    )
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
  it('serves imported inning scores even when player details are incomplete', async () => {
    const answer = await client.gameStatistics(gameId)
    expect(answer.line.steps.map(step => step.line.away.r)).deep.equals([1, 2])
    expect(answer.boxes.every(step => step.box === null)).equals(true)
    expect(answer.boxes[0].message).includes('incomplete')
    expect(answer.source.plays).length(2)
    expect(
      answer.source.plays.every(play => play.teamStation === undefined)
    ).equals(true)
    console.log('$ GET /games/<imported-game>/box-score?view=playback')
    console.log(
      JSON.stringify({
        lines: answer.line.steps.map(s => s.line.away.r),
        statistics: answer.boxes.map(s => s.message)
      })
    )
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
    expect(totals).has.keys(
      'batting',
      'pitching',
      'stats',
      'statFlags',
      'teamLines'
    )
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
    expect(tv.lines).deep.equals(first.line.steps)
    expect(tv.board).deep.equals(first.board)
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
    expect(GAME_SOCKET_PROTOCOL).equals(9)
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
    const apiKey = `${USER_API_KEY_PREFIX}${makeToken()}`
    const machine = makeToken()
    await db
      .insertInto('user_api_keys')
      .values({
        id: makeId('userApiKey'),
        user_id: actor.userId,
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
        user_id: actor.userId,
        label: 'Replay reader',
        token_hash: hashToken(machine)
      })
      .execute()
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
  it('gives a coach and a player his own names from one warm build, after every check of the route', async () => {
    const seed = await seedReplay(db, {
      password: randomBytes(20).toString('hex')
    })
    const id: string = seed.games.final
    const coach = await addPerson(db, 'names-coach')
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: coach.userId,
        scope_type: 'team',
        scope_id: REPLAY_TEAMS.home.id,
        role: 'coach'
      })
      .execute()
    // Two players on the roster, signed in as themselves.
    const player = async (last: string): Promise<Person> => {
      const row = await db
        .selectFrom('memberships')
        .innerJoin('users', 'users.id', 'memberships.user_id')
        .innerJoin('gumbo_ids', 'gumbo_ids.user_id', 'users.id')
        .select(['users.id', 'gumbo_ids.gumbo_id'])
        .where('team_id', '=', REPLAY_TEAMS.home.id)
        .where('last_name', '=', last)
        .executeTakeFirstOrThrow()
      const token = makeToken()
      await db
        .updateTable('users')
        .set({ login_enabled: true })
        .where('id', '=', row.id)
        .execute()
      await db
        .insertInto('auth_sessions')
        .values({
          id: makeId('authSession'),
          user_id: row.id,
          token_hash: hashToken(token),
          created_at: new Date(),
          expires_at: new Date(Date.now() + 3_600_000)
        })
        .execute()
      return { userId: row.id, gumboId: Number(row.gumbo_id), token }
    }
    const betts = await player('Betts')
    const freeman = await player('Freeman')
    const read = async (
      token: string,
      features = SCORING_FEATURES,
      protocol: number = GAME_SOCKET_PROTOCOL,
      game = id
    ): Promise<Response> =>
      await fetch(`${base}/games/${game}/box-score?view=playback`, {
        headers: {
          authorization: `Bearer ${token}`,
          [PROTOCOL_HEADER]: String(protocol),
          [SCORING_FEATURE_HEADER]: features
        }
      })
    /** The home side's first two batters, as the reader's last box has them. */
    const top = async (person: Person): Promise<string[]> => {
      const response = await read(person.token)
      expect(response.status).equals(200)
      const { readerNames, boxes } = (await response.json()) as GameStatistics
      const rows = boxes.at(-1)!.box!.home.batting
      // Whom he reads in full is whom his boxes have in full.
      for (const [gumboId, name] of Object.entries(readerNames ?? {}))
        for (const row of rows)
          if (row.id === Number(gumboId)) expect(row.name).equals(name)
      return [betts, freeman].map(
        one => rows.find(row => row.id === one.gumboId)!.name
      )
    }
    const names: Array<[string, Person, string[]]> = [
      ['a coach', coach, ['Mookie Betts', 'Freddie Freeman']],
      ['one player', betts, ['Mookie Betts', 'Freddie F']],
      ['another player', freeman, ['Mookie B', 'Freddie Freeman']]
    ]
    for (const order of [names, [...names].reverse()]) {
      // A write that changes nothing leaves the next reader to build.
      await db
        .updateTable('games')
        .set({ updated_at: new Date() })
        .where('id', '=', id)
        .execute()
      let kept: unknown
      for (const [who, person, expected] of order) {
        const shown = await top(person)
        console.log(`${who}: ${shown.join(', ')}`)
        expect(shown, who).deep.equals(expected)
        kept ??= playbackBuilds.kept(id)
        expect(kept).not.equals(undefined)
        expect(playbackBuilds.kept(id), who).equals(kept)
      }
    }

    // Every refusal stands before a build that is ready to answer.
    const refused = async (
      response: Response,
      status: number,
      reason?: string
    ): Promise<void> => {
      expect(response.status).equals(status)
      const body = JSON.stringify(await response.json())
      expect(body).not.include('source')
      if (reason != null) expect(body).include(reason)
    }
    await refused(await read(stranger.token), 403)
    await refused(
      await read(coach.token, SCORING_FEATURES, 6),
      503,
      'replayOutdated'
    )
    await db
      .deleteFrom('memberships')
      .where('user_id', '=', betts.userId)
      .execute()
    await refused(await read(betts.token), 403)
    // Nor is he the coach's to read in full, once he has left the team.
    expect(await top(coach)).deep.equals(['Mookie B', 'Freddie Freeman'])

    // An app that cannot read a runner's chain, once the game has one.
    const world = await addScorableTeams(db, { away: 'Wrens', home: 'Larks' })
    const chained = await addGame(db, {
      awayTeamId: world.teams.away.id,
      homeTeamId: world.teams.home.id,
      startAt: new Date(epoch)
    })
    const scorer = await addPerson(db, 'chain-owner', {
      owns: world.teams.home.id
    })
    const runner = world.setup.sides.away.battingOrder[1]
    await scoreDirectly(db, chained, world, [
      { type: 'gameFlow', kind: 'placeRunner', runner, base: '1B' },
      {
        type: 'pitch',
        call: 'B',
        beforeAdvances: [{ reason: 'Steal', runners: [runner] }]
      }
    ])
    const older = 'deferred-lineups-v1,live-scoring-v1'
    expect(
      (
        await read(
          scorer.token,
          SCORING_FEATURES,
          GAME_SOCKET_PROTOCOL,
          chained
        )
      ).status
    ).equals(200)
    expect(playbackBuilds.kept(chained)).not.equals(undefined)
    await refused(
      await read(scorer.token, older, GAME_SOCKET_PROTOCOL, chained),
      503,
      'updateRequired'
    )

    // An app that folds every game as Baseball, under other rules.
    await writeLockedRules(db, id, TEN_FIELDER_RULES)
    await top(coach)
    await refused(
      await read(coach.token, SCORING_FEATURES, 8),
      503,
      'updateRequired'
    )
    await top(coach)
  })
  it('replaces obsolete imported history on a correction', async () => {
    const before = await client.gameStatistics(gameId)
    await db
      .updateTable('games')
      .set({ status: 'inProgress' })
      .where('id', '=', gameId)
      .execute()
    const play = structuredClone(before.source.plays[0])
    play.result.awayScore = 4
    await postGamePlays(
      db,
      gameId,
      asPostEventsBody({
        mode: 'replace',
        source: { system: 'external' },
        plays: [play]
      })
    )
    const after = await client.gameStatistics(gameId)
    expect(after.version).not.equals(before.version)
    expect(after.line.steps.map(step => step.line.away.r)).deep.equals([4])
    expect(after.boxes).length(1)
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
