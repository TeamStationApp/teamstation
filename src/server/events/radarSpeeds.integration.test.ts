import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'

import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import {
  asPostEventsBody,
  type CurrentPlay,
  type GumboPlay
} from '../../common/gumboPlay'
import { defaultRadarSettings } from '../../common/nodeSettings'
import { NO_OVERRIDES } from '../../common/scoreboard'
import type { ScoringAction } from '../../common/scoring/actions'
import { asScoringMutation } from '../../common/scoring/scoringMutation'
import { type EventStore, ScoringSession } from '../../common/scoring/session'
import { type GameNotices, listenToGames } from '../../test/gameNotices'
import { playsReadAgainDuring } from '../../test/playNotices'
import {
  addGame,
  addScorableTeams,
  scratchDatabase,
  until
} from '../../test/scoreboardKit'
import type { Database } from '../db/database'
import { computeBoardTimeline } from '../scoreboard/boardTimeline'
import { logScoreboard } from '../scoreboard/scoreboardLog'
import { advancedTotals } from '../stats'
import { statRows } from '../stats/rows'
import { drain } from '../statsBuilder/builder'
import { postGamePlays, readPlays } from './postPlays'
import {
  radarReadings,
  refreshRadarSpeeds,
  scheduleRadarRefresh
} from './radarSpeeds'

describe('persisted radar speeds', function () {
  this.timeout(60000)
  let db: Kysely<Database>, drop: () => Promise<void>
  let notices: GameNotices
  before(async () => {
    const scratch = await scratchDatabase('radar_speeds')
    ;({ db, drop } = scratch)
    notices = await listenToGames(scratch.url)
  })
  after(async () => {
    await notices?.close()
    await drop?.()
  })
  async function fixture(): Promise<{
    id: string
    session: ScoringSession
    load: () => ReturnType<EventStore['load']>
    tick: (ms: number) => void
    score: (...actions: ScoringAction[]) => Promise<void>
    packet: (radar: any, offset?: number) => Promise<'inserted' | 'skipped'>
  }> {
    const context = await addScorableTeams(db, {
      home: 'Copper Comets',
      away: 'Silver Rockets'
    })
    const id = await addGame(db, {
      homeTeamId: context.teams.home.id,
      awayTeamId: context.teams.away.id,
      startAt: new Date()
    })
    let time = Date.parse('2026-01-01T12:00:00Z')
    let version = 0
    const load: EventStore['load'] = async gameId => {
      const game = await db
        .selectFrom('games')
        .select(['currentPlay', 'scoring_mutation'])
        .where('id', '=', gameId)
        .executeTakeFirstOrThrow()
      return {
        plays: (await readPlays(db, gameId)).map(r => r.gumbo as GumboPlay),
        currentPlay: game.currentPlay as CurrentPlay,
        scoringMutation:
          game.scoring_mutation == null
            ? undefined
            : asScoringMutation(game.scoring_mutation)
      }
    }
    const save: EventStore['save'] = async (_, changes) => {
      await postGamePlays(
        db,
        id,
        asPostEventsBody({
          ...changes,
          mode: 'live',
          source: { system: 'teamstation' }
        })
      )
      return await load(id)
    }
    const session = await ScoringSession.open(
      { load, save },
      id,
      { gamePk: id, ...context, rules: BASEBALL_GAME_RULES },
      {
        now: () => new Date(time),
        setTimer: () => null,
        clearTimer: () => undefined
      }
    )
    return {
      id,
      session,
      load: async () => await load(id),
      tick: (ms: number) => {
        time += ms
      },
      score: async (...actions: ScoringAction[]) => {
        for (const action of actions)
          expect(session.apply(action).problems).deep.equals([])
        await session.flush()
      },
      packet: async (radar: any, offset = 0) =>
        await logScoreboard(db, {
          gameId: id,
          version: ++version,
          at: time + offset,
          cause: 'publisher',
          actorId: null,
          publisher: { state: radar, receivedAt: time + offset },
          overrides: NO_OVERRIDES,
          radar
        })
    }
  }
  const pitches = (p: any): any[] =>
    (p?.playEvents ?? []).filter((e: any) => e.isPitch)
  it('retains an unchanged pitch when an earlier correction merges its at-bat', async () => {
    const f = await fixture()
    const actions: ScoringAction[] = [
      { type: 'pitch', call: 'B' },
      { type: 'result', eventType: 'single' },
      { type: 'pitch', call: 'C' }
    ]
    for (const [i, action] of actions.entries()) {
      await f.packet({ pitchSpeed: 80 + i })
      await f.score(action)
      f.tick(20000)
    }
    const before: any = (await f.load()).currentPlay
    expect(pitches(before)[0].pitchData.startSpeed).equals(82)
    await db.deleteFrom('scoreboard_log').where('game_id', '=', f.id).execute()
    f.tick(600000)
    expect(
      f.session.sync([actions[0], { type: 'pitch', call: 'B' }, actions[2]])
    ).deep.equals([])
    await f.session.flush()
    const changed: any = (await f.load()).currentPlay
    expect(changed.about.atBatIndex).not.equals(before.about.atBatIndex)
    expect(pitches(changed)[2].pitchData.startSpeed).equals(82)
    // Nothing changed: nobody is told.
    const { games: unchanged } = await playsReadAgainDuring(async () => {
      await refreshRadarSpeeds(db, f.id)
    })
    expect(unchanged).deep.equals([])
    expect(
      pitches((await f.load()).currentPlay)[2].pitchData.startSpeed
    ).equals(82)
    // A speed the at-bat lost is put back, and its viewers read the plays
    // again.
    await db
      .updateTable('games')
      .set({
        currentPlay: sql`"currentPlay" #- '{playEvents,2,pitchData,startSpeed}'`
      })
      .where('id', '=', f.id)
      .execute()
    const { games } = await playsReadAgainDuring(async () => {
      await refreshRadarSpeeds(db, f.id)
    })
    expect(games).deep.equals([f.id])
  })

  for (const eventType of ['single', 'strikeout'] as const)
    it(`retains equal-time batched pitches after ${eventType} across partial reposts and manual edits`, async () => {
      const f = await fixture()
      await f.packet({ pitchSpeed: 88 })
      const prefix: ScoringAction[] =
        eventType === 'strikeout'
          ? Array.from({ length: 3 }, () => ({ type: 'pitch', call: 'C' }))
          : [{ type: 'result', eventType }]
      const actions: ScoringAction[] = [
        ...prefix,
        { type: 'pitch', call: 'B', speed: 80 },
        { type: 'pitch', call: 'C', speed: 84 }
      ]
      expect(f.session.sync(actions)).deep.equals([])
      await f.session.flush()
      const speeds = async (): Promise<number[]> =>
        pitches((await f.load()).currentPlay).map(p => p.pitchData.startSpeed)
      expect(await speeds()).deep.equals([88, 88])
      await db
        .deleteFrom('scoreboard_log')
        .where('game_id', '=', f.id)
        .execute()
      // Only the current play is posted; its preceding at-bat stays in storage.
      const currentPlay: any = (await f.load()).currentPlay
      await postGamePlays(
        db,
        f.id,
        asPostEventsBody({
          plays: [],
          currentPlay,
          mode: 'live',
          source: { system: 'teamstation' }
        })
      )
      expect(await speeds()).deep.equals([88, 88])
      f.tick(600000)
      expect(
        f.session.sync([
          ...prefix,
          { type: 'pitch', call: 'B', speed: 84 },
          actions.at(-1)!
        ])
      ).deep.equals([])
      await f.session.flush()
      expect(await speeds()).deep.equals([84, 88])
      await refreshRadarSpeeds(db, f.id)
      expect(await speeds()).deep.equals([84, 88])
    })

  it('retains a pitch speed when an earlier pickoff is removed and reinserted after log expiry', async () => {
    const f = await fixture()
    await f.score(
      ...Array.from({ length: 4 }, (): ScoringAction => ({
        type: 'pitch',
        call: 'B'
      }))
    )
    await f.score({ type: 'gameFlow', kind: 'closePlay' })
    const runner = f.session.state.liveData.linescore.offense.first!.id
    const pickoff: ScoringAction = {
      type: 'runnerMovement',
      runner,
      to: '1B',
      reason: 'Safe from Pickoff'
    }
    f.tick(10000)
    await f.score(pickoff)
    f.tick(10000)
    await f.packet({ pitchSpeed: 82 })
    await f.score({ type: 'pitch', call: 'B' })
    const original: any = (await f.load()).currentPlay
    expect(pitches(original)[0].pitchData.startSpeed).equals(82)
    const actions = [...f.session.actions]
    await db.deleteFrom('scoreboard_log').where('game_id', '=', f.id).execute()
    expect(
      f.session.sync(actions.filter(action => action.type !== 'runnerMovement'))
    ).deep.equals([])
    await f.session.flush()
    const removed: any = (await f.load()).currentPlay
    expect(pitches(removed)[0].index).not.equals(pitches(original)[0].index)
    expect(pitches(removed)[0].pitchData.startSpeed).equals(82)
    expect(f.session.sync(actions)).deep.equals([])
    await f.session.flush()
    const reinserted: any = (await f.load()).currentPlay
    expect(pitches(reinserted)[0].index).equals(pitches(original)[0].index)
    expect(pitches(reinserted)[0].pitchData.startSpeed).equals(82)
    await refreshRadarSpeeds(db, f.id)
    expect(
      pitches((await f.load()).currentPlay)[0].pitchData.startSpeed
    ).equals(82)
  })

  it('keeps playback times when an earlier pitch changes radar category', async () => {
    const f = await fixture()
    const actions: ScoringAction[] = ['B', 'C', 'F'].map(call => ({
      type: 'pitch',
      call: call as 'B' | 'C' | 'F'
    }))
    for (const action of actions) {
      await f.score(action)
      f.tick(20000)
    }
    const original = (await computeBoardTimeline(db, f.id))!.steps.map(
      s => s.at
    )
    f.tick(600000)
    const corrected: ScoringAction[] = [
      { type: 'pitch', call: 'F' },
      ...actions.slice(1)
    ]
    expect(f.session.sync(corrected)).deep.equals([])
    await f.session.flush()
    const current = (await f.load()).currentPlay as any
    expect(Date.parse(current.teamStation.actionTimes[0])).equals(
      original[0] + 660000
    )
    expect(current.teamStation.playbackTimes.map(Date.parse)).deep.equals(
      original
    )
    const timeline = (await computeBoardTimeline(db, f.id))!.steps
    expect(timeline[0].at).equals(original[0])
    expect(timeline.every(s => s.at <= original[2])).equals(true)
    expect(timeline.find(s => s.at === original[1])?.state.strikes).equals(2)
    await refreshRadarSpeeds(db, f.id)
    expect((await computeBoardTimeline(db, f.id))!.steps).deep.equals(timeline)
  })

  it('clears measurements outside narrowed settings on refresh and repost', async () => {
    const setWindows = async (pitch: number, inPlay: number): Promise<void> => {
      for (const [key, value] of [
        ['radar.pitchWindowSec', pitch],
        ['radar.inPlayWindowSec', inPlay]
      ] as const)
        await db
          .insertInto('system_settings')
          .values({ key, value })
          .onConflict(c => c.column('key').doUpdateSet({ value }))
          .execute()
    }
    try {
      for (const hit of [false, true]) {
        await setWindows(3, 15)
        const f = await fixture()
        await f.packet(
          { pitchSpeed: 82, exitVelocity: 94 },
          hit ? -14000 : 2500
        )
        await f.score(
          hit
            ? { type: 'ballInPlay', contact: 'swing' }
            : { type: 'pitch', call: 'B' }
        )
        const prior = (await f.load()).currentPlay!
        expect(pitches(prior)[0].pitchData.startSpeed).equals(82)
        await setWindows(1, 10)
        await refreshRadarSpeeds(db, f.id)
        expect(
          pitches((await f.load()).currentPlay)[0].pitchData?.startSpeed
        ).equals(undefined)
        expect(
          pitches((await f.load()).currentPlay)[0].hitData?.launchSpeed
        ).equals(undefined)
        await postGamePlays(
          db,
          f.id,
          asPostEventsBody({
            mode: 'live',
            plays: [],
            currentPlay: prior,
            source: { system: 'teamstation' }
          })
        )
        expect(
          pitches((await f.load()).currentPlay)[0].pitchData?.startSpeed
        ).equals(undefined)
        expect(
          pitches((await f.load()).currentPlay)[0].hitData?.launchSpeed
        ).equals(undefined)
      }
    } finally {
      await db
        .deleteFrom('system_settings')
        .where('key', 'in', ['radar.pitchWindowSec', 'radar.inPlayWindowSec'])
        .execute()
    }
  })
  it('keeps all three speeds through dropped-third-strike current and completed reposts', async () => {
    const f = await fixture()
    for (const speed of [80, 81]) {
      await f.packet({ pitchSpeed: speed })
      await f.score({ type: 'pitch', call: 'C' })
      f.tick(10000)
    }
    await f.packet({ pitchSpeed: 82, exitVelocity: 95 })
    await f.score({ type: 'result', eventType: 'strikeout' })
    const current = (await f.load()).currentPlay!
    expect(pitches(current).map(p => p.pitchData?.startSpeed)).deep.equals([
      80, 81, 82
    ])
    expect(pitches(current).map(p => p.hitData?.launchSpeed)).deep.equals([
      undefined,
      undefined,
      undefined
    ])
    // Retention can remove packets. A client repost without server fields
    // must still retain the measurements for these same timed pitches.
    await db.deleteFrom('scoreboard_log').where('game_id', '=', f.id).execute()
    const withoutSpeeds = <T>(play: T): T => {
      const copy = structuredClone(play)
      for (const p of pitches(copy)) delete p.pitchData.startSpeed
      return copy
    }
    await postGamePlays(
      db,
      f.id,
      asPostEventsBody({
        mode: 'live',
        plays: [],
        currentPlay: withoutSpeeds(current),
        source: { system: 'teamstation' }
      })
    )
    expect(
      pitches((await f.load()).currentPlay).map(p => p.pitchData?.startSpeed)
    ).deep.equals([80, 81, 82])
    await f.score(
      {
        type: 'runnerMovement',
        runner: f.session.state.liveData.plays.currentPlay!.matchup.batter.id,
        to: '1B'
      },
      { type: 'gameFlow', kind: 'closePlay' }
    )
    const completed = (await f.load()).plays[0]
    await postGamePlays(
      db,
      f.id,
      asPostEventsBody({
        plays: [withoutSpeeds(completed)],
        source: { system: 'teamstation' }
      })
    )
    expect(
      pitches((await f.load()).plays[0]).map(p => p.pitchData?.startSpeed)
    ).deep.equals([80, 81, 82])
  })
  it('enriches current and completed plays, survives live/replacement reposts, and keeps final status', async () => {
    const f = await fixture()
    await f.packet({ pitchSpeed: 81 })
    await f.score({ type: 'pitch', call: 'B' })
    expect(
      pitches((await f.load()).currentPlay)[0].pitchData.startSpeed
    ).equals(81)
    f.tick(20000)
    await f.packet({ pitchSpeed: 83, exitVelocity: 96 }, -1000)
    await f.score(
      { type: 'ballInPlay', contact: 'swing' },
      { type: 'ballInPlay', contact: 'swing', launchAngle: 20 },
      { type: 'result', eventType: 'single' },
      { type: 'gameFlow', kind: 'closePlay' }
    )
    const stored = await f.load()
    expect(
      pitches(stored.plays[0]).map(p => [
        p.pitchData.startSpeed,
        p.hitData?.launchSpeed
      ])
    ).deep.equals([
      [81, undefined],
      [83, 96]
    ])
    await postGamePlays(
      db,
      f.id,
      asPostEventsBody({
        plays: stored.plays,
        source: { system: 'teamstation' }
      })
    )
    expect(pitches((await f.load()).plays[0])).deep.equals(
      pitches(stored.plays[0])
    )
    await db
      .updateTable('games')
      .set({ status: 'final' })
      .where('id', '=', f.id)
      .execute()
    await f.packet({ exitVelocity: 97 }, -500)
    await refreshRadarSpeeds(db, f.id)
    expect(pitches((await f.load()).plays[0])[1].hitData.launchSpeed).equals(97)
    expect(
      (
        await db
          .selectFrom('games')
          .select('status')
          .where('id', '=', f.id)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('final')
  })
  it('refreshes delayed packets after posting and never resurrects an undone pitch', async () => {
    const f = await fixture()
    await f.score({ type: 'pitch', call: 'C' })
    await f.packet({ pitchSpeed: 84 }, 2500)
    scheduleRadarRefresh(db, f.id, 10000)
    scheduleRadarRefresh(db, f.id, 10)
    await until(
      'delayed radar',
      async () =>
        pitches((await f.load()).currentPlay)[0]?.pitchData?.startSpeed === 84
    )
    expect(f.session.undo().problems).deep.equals([])
    await Promise.all([
      f.session.flush(),
      refreshRadarSpeeds(db, f.id),
      refreshRadarSpeeds(db, f.id)
    ])
    await refreshRadarSpeeds(db, f.id)
    expect(pitches((await f.load()).currentPlay)).length(0)
    expect((await f.load()).plays).length(0)
    await refreshRadarSpeeds(db, 'missing-game')
  })
  it('asks for the stats again when a stored ball’s exit velocity changes, and for nothing else', async () => {
    const f = await fixture()
    // Past the gap after each build, as a live game waits it out.
    let minutes = 0
    const build = async (): Promise<void> => {
      const at = new Date(Date.now() + ++minutes * 60000)
      await drain(db, () => at)
    }
    const asked = async (): Promise<number> =>
      Number(
        (
          await db
            .selectFrom('game_stats_state')
            .select('requested_generation')
            .where('game_id', '=', f.id)
            .executeTakeFirstOrThrow()
        ).requested_generation
      )
    const hardHit = async (): Promise<number> =>
      [
        ...advancedTotals(
          await statRows(db, { gameId: f.id, advanced: 'batting' })
        ).values()
      ].reduce((sum, { batting }) => sum + (batting?.hhb ?? 0), 0)
    const hit: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing', launchAngle: 40 },
      { type: 'result', eventType: 'single' }
    ]
    await f.score(...hit, { type: 'gameFlow', kind: 'closePlay' })
    await build()
    const built = await asked()
    // A fly ball with no reading is not hard hit.
    expect(await hardHit()).equals(0)
    // A correction is announced marked: no box score reads a pitch's speed,
    // and the build an exit velocity asks for announces itself.
    const marked = {
      game: f.id,
      kind: 'playEdits',
      generation: 0,
      speedsOnly: true
    }
    await notices.take(f.id)

    await f.packet({ pitchSpeed: 61, exitVelocity: 72 }, -500)
    await refreshRadarSpeeds(db, f.id)
    expect(
      pitches((await f.load()).plays[0]).at(-1).hitData.launchSpeed
    ).equals(72)
    expect(await asked()).equals(built + 1)
    expect(await notices.take(f.id)).deep.equals([marked])
    await build()
    expect(await hardHit()).equals(1)
    expect(await notices.take(f.id)).deep.equals([
      { game: f.id, kind: 'boxScore' }
    ])

    // Nothing new, then the pitch's own speed alone.
    await refreshRadarSpeeds(db, f.id)
    expect(await asked()).equals(built + 1)
    expect(await notices.take(f.id)).deep.equals([])
    await f.packet({ pitchSpeed: 64 }, -300)
    const { games } = await playsReadAgainDuring(async () => {
      await refreshRadarSpeeds(db, f.id)
    })
    expect(games).deep.equals([f.id])
    expect(await notices.take(f.id)).deep.equals([marked])
    expect(
      pitches((await f.load()).plays[0]).at(-1).pitchData.startSpeed
    ).equals(64)
    expect(await asked()).equals(built + 1)

    // A ball in the at-bat still open: its own post asks for the game.
    f.tick(60000)
    await f.score(...hit)
    const posted = await asked()
    await f.packet({ exitVelocity: 81 }, -500)
    await refreshRadarSpeeds(db, f.id)
    expect(
      pitches((await f.load()).currentPlay).at(-1).hitData.launchSpeed
    ).equals(81)
    expect(await asked()).equals(posted)
  })
  it('does not enrich imports, manual scoring or records with no times', async () => {
    const f = await fixture()
    await f.score(
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' }
    )
    await f.score({ type: 'gameFlow', kind: 'closePlay' })
    const source = (await f.load()).plays[0]
    for (const system of ['manual', 'teamstation']) {
      await db
        .updateTable('games')
        .set({ status: 'inProgress' })
        .where('id', '=', f.id)
        .execute()
      const copy = structuredClone(source) as any
      delete copy.teamStation.actionTimes
      await postGamePlays(
        db,
        f.id,
        asPostEventsBody({ plays: [copy], source: { system } })
      )
      await f.packet({ pitchSpeed: 85 })
      await refreshRadarSpeeds(db, f.id)
      expect(
        pitches((await f.load()).plays[0]).some(
          p => p.pitchData?.startSpeed != null
        )
      ).equals(false)
    }
    expect(
      await radarReadings(db, f.id, [null], defaultRadarSettings)
    ).deep.equals([])
  })
  it('enriches an imported game, whose plays hold the records an import is given', async () => {
    const f = await fixture()
    const started = new Date(Date.parse('2026-01-01T12:00:00Z')).toISOString()
    const setup = f.session.state.liveData.boxscore.teams
    const batter = setup.away.battingOrder[0]
    const pitcher = setup.home.defense.P
    const pitch = (code: string): Record<string, unknown> => ({
      isPitch: true,
      type: 'pitch',
      startTime: started,
      details: { code, call: { code }, isStrike: true, isBall: false }
    })
    await postGamePlays(
      db,
      f.id,
      asPostEventsBody({
        plays: [
          {
            about: {
              atBatIndex: 0,
              inning: 1,
              halfInning: 'top',
              startTime: started
            },
            result: { eventType: 'strikeout', awayScore: 0, homeScore: 0 },
            count: { balls: 0, strikes: 3, outs: 1 },
            matchup: { batter: { id: batter }, pitcher: { id: pitcher } },
            runners: [],
            playEvents: [pitch('C'), pitch('C'), pitch('C')]
          }
        ],
        source: { system: 'outsideScorer' }
      })
    )
    expect((await f.load()).plays[0].teamStation).not.equals(undefined)
    await f.packet({ pitchSpeed: 85 })
    await refreshRadarSpeeds(db, f.id)
    expect(
      pitches((await f.load()).plays[0]).some(
        p => p.pitchData?.startSpeed === 85
      )
    ).equals(true)
  })
  it('gives an import the readings logged before it, straight from the post', async () => {
    const f = await fixture()
    const started = new Date(Date.parse('2026-01-01T12:00:00Z')).toISOString()
    const setup = f.session.state.liveData.boxscore.teams
    // The radar read the pitch before the outside scorer posted it.
    await f.packet({ pitchSpeed: 87 })
    await postGamePlays(
      db,
      f.id,
      asPostEventsBody({
        plays: [
          {
            about: {
              atBatIndex: 0,
              inning: 1,
              halfInning: 'top',
              startTime: started
            },
            result: { eventType: 'strikeout', awayScore: 0, homeScore: 0 },
            count: { balls: 0, strikes: 3, outs: 1 },
            matchup: {
              batter: { id: setup.away.battingOrder[0] },
              pitcher: { id: setup.home.defense.P }
            },
            runners: [],
            playEvents: ['C', 'C', 'C'].map(code => ({
              isPitch: true,
              type: 'pitch',
              startTime: started,
              details: { code, call: { code }, isStrike: true, isBall: false }
            }))
          }
        ],
        source: { system: 'outsideScorer' }
      })
    )
    expect(
      pitches((await f.load()).plays[0]).some(
        p => p.pitchData?.startSpeed === 87
      )
    ).equals(true)
  })
  it('keeps plain corrections on their reading but rematches changed pitch categories', async () => {
    const f = await fixture()
    await f.packet({ pitchSpeed: 80 })
    await f.score({ type: 'pitch', call: 'B' })
    f.tick(60000)
    expect(f.session.sync([{ type: 'pitch', call: 'C' }])).deep.equals([])
    await f.session.flush()
    expect(
      pitches((await f.load()).currentPlay)[0].pitchData.startSpeed
    ).equals(80)
    await f.packet({ pitchSpeed: 90 })
    expect(f.session.sync([{ type: 'pitch', call: 'F' }])).deep.equals([])
    await f.session.flush()
    expect(
      pitches((await f.load()).currentPlay)[0].pitchData.startSpeed
    ).equals(90)
  })
})
