import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asGameDetail, asRosterEntry, type RosterEntry } from '../../common/api'
import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import type { GumboPlay } from '../../common/gumboPlay'
import { FOLD_VERSION, type ScoringAction } from '../../common/scoring/actions'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import {
  type EventStore,
  type SaveChange,
  ScoringSession,
  type StoredGame
} from '../../common/scoring/session'
import { userIdOfGumbo } from '../../common/userId'
import { startingSetup, teamsOf } from './developmentSession'
import { overrideActions, overrideDraftOf } from './overrideModel'
import {
  memoryStore,
  olderSaveFoldsAlike,
  type OlderSaveReads
} from './scoringSource'

const game = asGameDetail({
  nonMemberView: false,
  id: 'g1',
  awayTeamId: 'away',
  homeTeamId: 'home',
  awayTeamName: 'Owls',
  homeTeamName: 'Hawks',
  divisionId: null,
  startAt: null,
  venue: null,
  status: 'scheduled',
  homeScore: null,
  awayScore: null,
  ingestStatus: 'pending',
  ingestMessage: null,
  canScore: true,
  videos: []
})
const roster = (first: number): RosterEntry[] =>
  Array.from({ length: 9 }, (_, i) =>
    asRosterEntry({
      userId: userIdOfGumbo(first + i),
      gumboId: first + i,
      shortName: `Player ${first + i}`,
      jersey: String(i + 1),
      positions: [],
      isPlayer: true,
      role: 'member',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null
    })
  )
const away = roster(101)
const home = roster(201)
const context = {
  gamePk: game.id,
  teams: teamsOf(game),
  setup: startingSetup(game, away, home),
  rules: BASEBALL_GAME_RULES
}

const ball: ScoringAction = { type: 'pitch', call: 'B' }
const strike: ScoringAction = { type: 'pitch', call: 'C' }
const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
const walk = [ball, ball, ball, ball, close]
const strikeout = [strike, strike, strike, close]

const copied = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** The game as a build that does not know `keepAtBat` reads it. */
const asOlderBuildReads = (stored: StoredGame): StoredGame =>
  JSON.parse(
    JSON.stringify(stored).replace(/,"keepAtBat":true/g, '')
  ) as StoredGame

/** What tells one fold of a play from another: its place, its half, its batter and its result. */
const results = (
  plays: GumboPlay[]
): Array<[number, string, number, string, number]> =>
  plays
    .map((play): [number, string, number, string, number] => [
      play.about.atBatIndex,
      play.about.halfInning ?? '',
      Number(play.matchup?.batter?.id ?? 0),
      play.result.eventType ?? '',
      play.result.awayScore ?? 0
    ])
    .sort((a, b) => a[0] - b[0])

function applied(session: ScoringSession, actions: ScoringAction[]): void {
  for (const action of actions)
    expect(session.apply(action).problems, JSON.stringify(action)).deep.equals(
      []
    )
}

/**
 * The server's copy of a game this build scored: two walks, a ball, a steal
 * of third and of home, and the half ended with that at-bat kept, then the
 * other side struck out.
 */
async function servedGame(): Promise<
  EventStore & { games: Map<string, StoredGame> }
> {
  const server = memoryStore()
  const scorer = await ScoringSession.open(server, game.id, context)
  applied(scorer, [...walk, ...walk, ball])
  const second = scorer.state.liveData.linescore.offense.second!.id
  applied(scorer, [
    { type: 'baseRunning', kind: 'steal', runner: second, to: '3B' },
    { type: 'baseRunning', kind: 'steal', runner: second, to: 'home' },
    { type: 'gameFlow', kind: 'endHalf', keepAtBat: true },
    ...strikeout,
    ...strikeout,
    ...strikeout
  ])
  await scorer.flush()
  return server
}

/**
 * The server's copy of a game whose top of the first holds a fielder's
 * choice with `outs` out: that many strikeouts and a walk, then a ball to
 * the shortstop, the batter safe at first and the runner from first put out
 * at second. With two out the putout ends the half, filed by the current
 * fold: the out's row, with its out number, and the batter's safe row, which
 * a fold before 7 leaves out.
 */
async function servedChoiceGame(
  outs: number,
  batterOut = false,
  runnerOutToo = false
): Promise<StoredGame> {
  const server = memoryStore()
  const scorer = await ScoringSession.open(server, game.id, context)
  for (let out = 0; out < outs; out++) applied(scorer, strikeout)
  applied(scorer, walk)
  const defense = scorer.state.liveData.boxscore.teams.home.defense
  const runner = scorer.state.liveData.linescore.offense.first!.id
  const batter = scorer.state.liveData.linescore.offense.batter!.id
  // Out on the play, the batter at first; the runner too when both are.
  const batterPutOut = {
    type: 'runnerMovement' as const,
    runner: batter,
    to: '1B' as const,
    out: true,
    fielders: [defense.SS!, defense['1B']!]
  }
  const runnerOn = {
    type: 'runnerMovement' as const,
    runner,
    to: '2B' as const,
    ...(runnerOutToo
      ? { out: true, fielders: [defense['1B']!, defense.SS!] }
      : {})
  }
  applied(scorer, [
    { type: 'ballInPlay', contact: 'swing', fielder: defense.SS! },
    { type: 'result', eventType: 'fielders_choice' },
    ...(batterOut
      ? runnerOutToo
        ? [batterPutOut, runnerOn]
        : [runnerOn, batterPutOut]
      : [
          {
            type: 'runnerMovement' as const,
            runner: batter,
            to: '1B' as const
          },
          {
            type: 'runnerMovement' as const,
            runner,
            to: '2B' as const,
            out: true,
            fielders: [defense.SS!, defense['2B']!]
          }
        ])
  ])
  if (scorer.state.pending != null) applied(scorer, [close])
  await scorer.flush()
  return copied(server.games.get(game.id)!)
}

/**
 * A phone on a build from before `keepAtBat`: it reads the server's game as
 * that build does, scores a strikeout, and queues the save, which it holds
 * on its copy of the game as the server sent it. Answers that copy and the
 * save it queued.
 */
async function olderBuildScores(
  served: StoredGame
): Promise<{ held: StoredGame; queued: SaveChange }> {
  const phone = memoryStore(new Map([[game.id, copied(served)]]))
  let queued: SaveChange | undefined
  const older = await ScoringSession.open(
    {
      load: async () => asOlderBuildReads(served),
      save: async (gameId, change) => {
        queued = change
        return await phone.save(gameId, change)
      }
    },
    game.id,
    context
  )
  applied(older, strikeout)
  await older.flush()
  return { held: await phone.load(game.id), queued: queued! }
}

/** What this build would have saved, scoring `actions` on the server's game. */
async function thisBuildSaves(
  served: StoredGame,
  actions: ScoringAction[]
): Promise<SaveChange> {
  let saved: SaveChange | undefined
  const store = memoryStore(new Map([[game.id, copied(served)]]))
  const current = await ScoringSession.open(
    {
      load: store.load,
      save: async (gameId, change) => {
        saved = change
        return await store.save(gameId, change)
      }
    },
    game.id,
    context
  )
  applied(current, actions)
  await current.flush()
  return saved!
}

const unread = async (): Promise<never> => {
  throw new Error('not read')
}

describe('a save of plays an older build queued', function () {
  it('is held where the game kept an at-bat at the end of a half: that build misplaced its plays', async function () {
    const server = await servedGame()
    const served = copied(server.games.get(game.id)!)
    const { held, queued } = await olderBuildScores(served)
    const expected = await thisBuildSaves(served, strikeout)
    // The older build writes its strikeout over the play at 5; this build
    // adds it at 6.
    expect(results(queued.plays).map(([index]) => index)).deep.equals([5])
    expect(results(expected.plays).map(([index]) => index)).deep.equals([6])
    expect(results(queued.plays)[0].slice(1)).deep.equals(
      results(expected.plays)[0].slice(1)
    )
    expect(
      await olderSaveFoldsAlike(null, {
        held: async () => held,
        server: async () => served
      })
    ).equals(false)
    expect(
      await olderSaveFoldsAlike(3, {
        held: async () => held,
        server: async () => served
      })
    ).equals(false)
  })

  it('is held where the server kept an at-bat after the phone read the game', async function () {
    const plain = memoryStore()
    const scorer = await ScoringSession.open(plain, game.id, context)
    applied(scorer, [...walk])
    await scorer.flush()
    const read = copied(plain.games.get(game.id)!)
    const kept = await servedGame()
    expect(
      await olderSaveFoldsAlike(null, {
        held: async () => read,
        server: async () => copied(kept.games.get(game.id)!)
      })
    ).equals(false)
  })

  it('goes as it was queued in any other game, where both builds fold every play alike', async function () {
    const server = memoryStore()
    const scorer = await ScoringSession.open(server, game.id, context)
    applied(scorer, [...walk, ...walk, ball])
    const second = scorer.state.liveData.linescore.offense.second!.id
    applied(scorer, [
      { type: 'baseRunning', kind: 'steal', runner: second, to: '3B' },
      { type: 'gameFlow', kind: 'endHalf' },
      ...strikeout
    ])
    await scorer.flush()
    const served = copied(server.games.get(game.id)!)
    const { held, queued } = await olderBuildScores(served)
    const expected = await thisBuildSaves(served, strikeout)
    expect(results(queued.plays)).deep.equals(results(expected.plays))
    expect(
      await olderSaveFoldsAlike(null, {
        held: async () => held,
        server: async () => served
      })
    ).equals(true)
    // With nothing on the phone, the server's game alone is judged.
    expect(
      await olderSaveFoldsAlike(null, {
        held: async () => undefined,
        server: async () => served
      })
    ).equals(true)
  })

  it('holds a fold-5 save if the held game has pre-pitch decisions', async function () {
    const store = memoryStore()
    const scorer = await ScoringSession.open(store, game.id, context)
    applied(scorer, [
      ...walk,
      {
        type: 'pitch',
        call: 'B',
        retainPitchFor: [scorer.state.liveData.linescore.offense.batter!.id]
      }
    ])
    await scorer.flush()
    const stored = copied(store.games.get(game.id)!)
    expect(
      await olderSaveFoldsAlike(5, { held: async () => stored, server: unread })
    ).equals(false)
  })

  it('compares error reuse against the preceding fold on both copies of a queued save', async function () {
    const store = memoryStore()
    const scorer = await ScoringSession.open(store, game.id, context)
    applied(scorer, [...walk, ...walk, ...walk, ball])
    const { offense, defense } = scorer.state.liveData.linescore
    const advance = {
      type: 'runnerMovement',
      reason: 'Throwing Error',
      error: defense.SS!.id
    } as const
    applied(scorer, [{ ...advance, runner: offense.third!.id, to: 'home' }])
    const event =
      scorer.state.liveData.plays.currentPlay!.runners.at(-1)!.details
        .playIndex!
    await scorer.flush()
    const original = await store.load(game.id)
    for (const fresh of [false, true]) {
      const trial = memoryStore(new Map([[game.id, copied(original)]]))
      const reader = await ScoringSession.open(trial, game.id, context)
      applied(reader, [
        {
          ...advance,
          runner: offense.second!.id,
          to: '3B',
          ...(fresh ? { error: defense['3B']!.id } : { errorEvent: event })
        },
        { ...advance, runner: offense.first!.id, to: '2B', errorEvent: event }
      ])
      await reader.flush()
      const stored = await trial.load(game.id)
      expect(
        await olderSaveFoldsAlike(5, {
          held: async () => stored,
          server: async () => stored
        })
      ).equals(!fresh)
      expect(
        await olderSaveFoldsAlike(5, {
          held: async () => undefined,
          server: async () => stored
        })
      ).equals(!fresh)
    }
  })

  it('goes as it was queued from the current fold, unread', async function () {
    expect(
      await olderSaveFoldsAlike(FOLD_VERSION, { held: unread, server: unread })
    ).equals(true)
  })

  for (const variant of ['score', 'runner'])
    it(`permits a fold-4 queued save after an ordinary new-editor correction: ${variant}`, async function () {
      const store = memoryStore()
      const starting = copied(context)
      const scorer = await ScoringSession.open(store, game.id, starting)
      applied(scorer, [ball])
      const prepared = overrideActions(scorer.state, {
        ...overrideDraftOf(scorer.state),
        awayScore: 2,
        ...(variant === 'runner' ? { bases: [102, null, null] } : {})
      })
      if ('error' in prepared) throw new Error(prepared.error)
      expect(prepared.actions[0]).not.property('batterIndex')
      expect(prepared.actions[0]).not.property('clearPitcher')
      applied(scorer, prepared.actions)
      await scorer.flush()
      const stored = copied(store.games.get(game.id)!)
      expect(
        await olderSaveFoldsAlike(4, {
          held: async () => stored,
          server: async () => stored
        })
      ).equals(true)
    })

  it('holds older saves for a late-start score edit before assigning the pitcher', async function () {
    const store = memoryStore()
    const starting = copied(context)
    starting.setup.sides.home.defense.P = null
    const scorer = await ScoringSession.open(store, game.id, starting)
    const prepared = overrideActions(scorer.state, {
      ...overrideDraftOf(scorer.state),
      inning: 3,
      awayScore: 2
    })
    if ('error' in prepared) throw new Error(prepared.error)
    expect(copied(prepared.actions[0])).not.property('pitcher')
    expect(prepared.actions[0]).property('clearPitcher', true)
    applied(scorer, prepared.actions)
    expect(scorer.state.liveData.linescore.currentInning).equals(3)
    expect(scorer.state.liveData.linescore.teams.away.runs).equals(2)
    await scorer.flush()
    const stored = copied(store.games.get(game.id)!)
    expect(
      await olderSaveFoldsAlike(4, { held: async () => stored, server: unread })
    ).equals(false)
    expect(
      await olderSaveFoldsAlike(4, {
        held: async () => undefined,
        server: async () => stored
      })
    ).equals(false)
    expect(
      await olderSaveFoldsAlike(FOLD_VERSION, { held: unread, server: unread })
    ).equals(true)
  })

  it('holds pre-5 saves when either copy contains new override semantics, but permits old games', async function () {
    const store = memoryStore()
    const scorer = await ScoringSession.open(store, game.id, context)
    applied(scorer, [ball])
    await scorer.flush()
    const plain = copied(store.games.get(game.id)!)
    for (const action of [
      { type: 'gameFlow', kind: 'override', clearPitcher: true },
      { type: 'gameFlow', kind: 'override', batterIndex: 4 },
      { type: 'lineup', kind: 'roster', setup: {}, replaces: 1 }
    ]) {
      const changed = copied(plain)
      const record = changed.currentPlay as unknown as {
        teamStation: { actions: unknown[] }
      }
      record.teamStation.actions.push(action)
      expect(
        await olderSaveFoldsAlike(4, {
          held: async () => changed,
          server: unread
        })
      ).equals(false)
      expect(
        await olderSaveFoldsAlike(4, {
          held: async () => plain,
          server: async () => changed
        })
      ).equals(false)
      expect(
        await olderSaveFoldsAlike(FOLD_VERSION, {
          held: unread,
          server: unread
        })
      ).equals(true)
    }
    expect(
      await olderSaveFoldsAlike(4, {
        held: async () => plain,
        server: async () => plain
      })
    ).equals(true)
    const legacyRoster = copied(plain)
    const legacyRecord = legacyRoster.currentPlay as unknown as {
      teamStation: { actions: unknown[] }
    }
    legacyRecord.teamStation.actions.push({
      type: 'lineup',
      kind: 'roster',
      setup: {}
    })
    expect(
      await olderSaveFoldsAlike(4, {
        held: async () => legacyRoster,
        server: async () => legacyRoster
      })
    ).equals(true)
    const kept = await servedGame()
    expect(
      await olderSaveFoldsAlike(4, {
        held: async () => undefined,
        server: async () => copied(kept.games.get(game.id)!)
      })
    ).equals(true)
  })
  it('holds a fold-6 save when either copy ends a half on a fielder’s choice', async function () {
    const chosen = await servedChoiceGame(2)
    const plain = await servedChoiceGame(1)
    const unread = async (): Promise<StoredGame> => {
      throw new Error('not read')
    }
    // A third-out choice: its putout made the third out. The batter's row
    // beside it, when the engine files one, is not out.
    const third = chosen.plays.find(
      play => play.result.eventType === 'force_out'
    ) as
      | {
          runners: Array<{ movement: { outNumber?: number } }>
          teamStation: { actions: unknown[] }
        }
      | undefined
    expect(
      third?.runners.map(runner => runner.movement.outNumber ?? null)
    ).to.include(3)
    expect(third?.teamStation.actions).to.deep.include({
      type: 'result',
      eventType: 'fielders_choice'
    })
    expect(
      await olderSaveFoldsAlike(6, {
        held: async () => chosen,
        server: unread
      })
    ).equals(false)
    expect(
      await olderSaveFoldsAlike(6, {
        held: async () => plain,
        server: async () => chosen
      })
    ).equals(false)
    expect(
      await olderSaveFoldsAlike(6, {
        held: async () => undefined,
        server: async () => chosen
      })
    ).equals(false)
    // A choice that puts the batter out for the third out: both folds file
    // the same rows, so nothing is held.
    const batterOut = await servedChoiceGame(2, true)
    const ended = batterOut.plays.at(-1) as unknown as {
      matchup: { batter: { id: number } }
      runners: Array<{
        details: { runner: { id: number } }
        movement: { isOut?: boolean; outNumber?: number }
      }>
    }
    expect(
      ended.runners
        .filter(row => row.movement.outNumber === 3)
        .map(row => row.details.runner.id)
    ).deep.equals([ended.matchup.batter.id])
    expect(
      await olderSaveFoldsAlike(6, {
        held: async () => batterOut,
        server: async () => batterOut
      })
    ).equals(true)
    // The batter out for the second out and the runner for the third: the
    // batter is out on the play, so both folds file the same rows.
    const bothOut = await servedChoiceGame(1, true, true)
    const both = bothOut.plays.at(-1) as unknown as typeof ended
    expect(
      both.runners
        .filter(row => row.movement.isOut === true)
        .map(row => [
          row.details.runner.id === both.matchup.batter.id,
          row.movement.outNumber
        ])
    ).to.have.deep.members([
      [true, 2],
      [false, 3]
    ])
    expect(
      await olderSaveFoldsAlike(6, {
        held: async () => bothOut,
        server: async () => bothOut
      })
    ).equals(true)
    // A choice with one out leaves the half open: both folds agree.
    expect(
      await olderSaveFoldsAlike(6, {
        held: async () => plain,
        server: async () => plain
      })
    ).equals(true)
    // The current fold reads neither copy.
    expect(
      await olderSaveFoldsAlike(FOLD_VERSION, { held: unread, server: unread })
    ).equals(true)
  })
  it('holds a pre-9 save where either copy holds an action only fold 9 reads, and lets a baseball game’s go', async function () {
    const store = memoryStore()
    const scorer = await ScoringSession.open(store, game.id, context)
    applied(scorer, [ball])
    await scorer.flush()
    const plain = copied(store.games.get(game.id)!)
    for (const action of [
      { type: 'batteryEvent', kind: 'illegal_pitch' },
      { type: 'result', eventType: 'hit_by_pitch', inZone: true },
      { type: 'pitch', call: 'U' },
      {
        type: 'runnerMovement',
        runner: 101,
        to: '1B',
        out: true,
        reason: 'Left Base Early'
      }
    ]) {
      const changed = copied(plain)
      const record = changed.currentPlay as unknown as {
        teamStation: { actions: unknown[] }
      }
      record.teamStation.actions.push(action)
      expect(
        await olderSaveFoldsAlike(8, {
          held: async () => changed,
          server: unread
        }),
        JSON.stringify(action)
      ).equals(false)
      expect(
        await olderSaveFoldsAlike(8, {
          held: async () => plain,
          server: async () => changed
        }),
        JSON.stringify(action)
      ).equals(false)
    }
    // A baseball game holds none of them: its fold-8 save goes as queued.
    expect(
      await olderSaveFoldsAlike(8, {
        held: async () => plain,
        server: async () => plain
      })
    ).equals(true)
    const served = await servedGame()
    expect(
      await olderSaveFoldsAlike(8, {
        held: async () => undefined,
        server: async () => copied(served.games.get(game.id)!)
      })
    ).equals(true)
    // A save queued at fold 9 is read as this build reads it.
    expect(FOLD_VERSION).equals(9)
    expect(
      await olderSaveFoldsAlike(9, { held: unread, server: unread })
    ).equals(true)
  })

  it('holds a pre-9 save in a game whose rules fold otherwise than Baseball, by its rules alone', async function () {
    const store = memoryStore()
    const scorer = await ScoringSession.open(store, game.id, context)
    applied(scorer, [ball])
    await scorer.flush()
    const plain = copied(store.games.get(game.id)!)
    const chain = {
      presetId: 'ipride.C' as const,
      rules: PRESETS['ipride.C'].rules
    }
    const softball = asGameDetail({
      ...game,
      rules: rulesForGame({ homeRules: chain, awayRules: chain })
    })
    const reads = (detail: typeof game | undefined): OlderSaveReads => ({
      held: async () => plain,
      server: async () => plain,
      game: async () => detail
    })
    // Its plays hold only ordinary actions, which fold 8 reads alike.
    expect(await olderSaveFoldsAlike(8, reads(softball))).equals(false)
    expect(await olderSaveFoldsAlike(null, reads(softball))).equals(false)
    expect(await olderSaveFoldsAlike(9, reads(softball))).equals(true)
    // Baseball's rules, or a copy with none, fold as that build does.
    const baseball = asGameDetail({ ...game, rules: BASEBALL_GAME_RULES })
    expect(await olderSaveFoldsAlike(8, reads(baseball))).equals(true)
    expect(await olderSaveFoldsAlike(8, reads(game))).equals(true)
    expect(await olderSaveFoldsAlike(8, reads(undefined))).equals(true)
  })

  it('throws a server read that failed, for the queue to try again', async function () {
    const server = memoryStore()
    const scorer = await ScoringSession.open(server, game.id, context)
    applied(scorer, walk)
    await scorer.flush()
    const held = copied(server.games.get(game.id)!)
    let failure: unknown
    try {
      await olderSaveFoldsAlike(null, {
        held: async () => held,
        server: async () => {
          throw new Error('offline')
        }
      })
    } catch (error) {
      failure = error
    }
    expect(failure).property('message', 'offline')
  })
  it('holds a fold-7 save when either copy has an override that keeps the runners', async function () {
    const withOverride = async (
      fields: Partial<Extract<ScoringAction, { type: 'gameFlow' }>>
    ): Promise<StoredGame> => {
      const store = memoryStore()
      const scorer = await ScoringSession.open(store, game.id, context)
      applied(scorer, [
        ...walk,
        ...walk,
        { type: 'gameFlow', kind: 'override', outs: 1, ...fields },
        ball
      ])
      await scorer.flush()
      return copied(store.games.get(game.id)!)
    }
    const kept = await withOverride({ keepBases: true })
    const unmarked = await withOverride({})
    const listed = await withOverride({ bases: [102, 101, null] })
    expect(
      await olderSaveFoldsAlike(7, { held: async () => kept, server: unread })
    ).equals(false)
    expect(
      await olderSaveFoldsAlike(7, {
        held: async () => unmarked,
        server: async () => kept
      })
    ).equals(false)
    for (const stored of [unmarked, listed])
      expect(
        await olderSaveFoldsAlike(7, {
          held: async () => stored,
          server: async () => stored
        })
      ).equals(true)
    // A fold-8 build keeps the runners as this one does: neither copy's
    // override holds its save. (Fold 9's Game Rules still read both copies.)
    expect(
      await olderSaveFoldsAlike(8, {
        held: async () => kept,
        server: async () => kept
      })
    ).equals(true)
  })
})
