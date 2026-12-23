import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  after,
  ball,
  close,
  endHalf,
  game,
  outs,
  strike,
  TEAMS
} from '../../test/scoringGames'
import { rulesForGame } from '../gameRules/forGame'
import { type PresetId, PRESETS } from '../gameRules/presets'
import type { GameRules } from '../gameRules/types'
import { gumboViolations } from '../gumbo/validate'
import { asGumboPlay, type GumboPlay } from '../gumboPlay'
import { userIdOfGumbo } from '../userId'
import type { ScoringAction } from './actions'
import { applyAction } from './apply'
import type { GameRulesForGame } from './gameRules'
import {
  foldCurrentPlay,
  foldPlay,
  replayPlays,
  type Segment,
  segmentAfter
} from './gumbo'
import {
  applyOverride,
  freshGame,
  newSetup,
  type Override,
  overrideOf
} from './lineup'
import { countAfterPitch, playEligibility, tiebreakerSetupError } from './rules'
import { asGameState, copyState, type GameState, setupOf } from './state'

/** The kit's nine a side: visitors 1-9, the home side 10-18. */
function rosters(): Record<
  'away' | 'home',
  Array<{ userId: string; gumboId: number; shortName: string; jersey: string }>
> {
  const side = (
    start: number
  ): Array<{
    userId: string
    gumboId: number
    shortName: string
    jersey: string
  }> =>
    Array.from({ length: 9 }, (_, i) => ({
      userId: userIdOfGumbo(start + i),
      gumboId: start + i,
      shortName: `Player ${i + 1}`,
      jersey: String(i + 1)
    }))
  return { away: side(1), home: side(10) }
}

/** A preset's rules on both sides, with `change` over its switches. */
function rulesFor(
  presetId: PresetId,
  change: Partial<GameRules> = {}
): GameRulesForGame {
  const chain = { presetId, rules: { ...PRESETS[presetId].rules, ...change } }
  return rulesForGame({ homeRules: chain, awayRules: chain })
}

/** The kit's game under `rules`. */
function gameUnder(rules: GameRulesForGame): GameState {
  return freshGame(
    'g1',
    TEAMS,
    newSetup(TEAMS, rosters(), false, rules.rules),
    undefined,
    rules
  )
}

const IPRIDE_C = rulesFor('ipride.C')
const FOUL_OUT = rulesFor('usaSoftball.slowpitch.mens.C')

const pitch = (
  call: 'B' | 'C' | 'S' | 'F' | 'T' | 'L' | 'U'
): ScoringAction => ({
  type: 'pitch',
  call
})
const foul = pitch('F')

/** The count as the board shows it: `balls-strikes`. */
function count(state: GameState): string {
  const line = state.liveData.linescore
  return `${line.balls}-${line.strikes}`
}
/** The count the play at the plate opened with or stands at. */
function playCount(state: GameState): string {
  const { balls, strikes } = state.liveData.plays.currentPlay!.count
  return `${balls}-${strikes}`
}
function courtesy(state: GameState): number | undefined {
  return state.liveData.linescore.courtesyFoulsUsed
}

/**
 * Scores the actions as a session does, folding each completed play with the
 * setup before its first action and the actions that made it.
 */
function score(
  start: GameState,
  actions: ScoringAction[]
): {
  state: GameState
  plays: GumboPlay[]
  current: ReturnType<typeof foldCurrentPlay>
} {
  let state = start
  let segment: Segment = { setupBefore: setupOf(start), actions: [] }
  const plays: GumboPlay[] = []
  for (const action of actions) {
    const applied = applyAction(state, action)
    expect(applied.problems, JSON.stringify(action)).deep.equals([])
    const split = segmentAfter(state, action, applied, segment)
    for (const { play, segment: done } of split.finished)
      plays.push(foldPlay(applied.state, play, done))
    segment = split.current
    state = applied.state
  }
  return {
    state,
    plays,
    current: foldCurrentPlay(state, state.liveData.plays.currentPlay, segment)
  }
}

function contextOf(
  start: GameState,
  rules: GameRulesForGame
): Parameters<typeof replayPlays>[1] {
  return { gamePk: 'g1', teams: TEAMS, setup: setupOf(start), rules }
}

describe('the count a game starts from', function () {
  it('starts every plate appearance and half at the start count', function () {
    const start = gameUnder(IPRIDE_C)
    expect(count(start)).equals('1-1')
    expect(playCount(start)).equals('1-1')
    // The next batter after a strikeout, a walk and a ball in play.
    const struckOut = after(start, strike, strike, close)
    expect(outs(struckOut)).equals(1)
    expect([count(struckOut), playCount(struckOut)]).deep.equals(['1-1', '1-1'])
    const walked = after(struckOut, ball, ball, ball, close)
    expect(walked.liveData.linescore.offense.first?.id).equals(2)
    expect([count(walked), playCount(walked)]).deep.equals(['1-1', '1-1'])
    const batted = after(
      walked,
      { type: 'ballInPlay', contact: 'swing', fielder: 12 },
      { type: 'result', eventType: 'single' },
      close
    )
    expect([count(batted), playCount(batted)]).deep.equals(['1-1', '1-1'])
    // The first batter of the next half.
    const nextHalf = after(batted, strike, strike, close, strike, strike, close)
    expect(nextHalf.liveData.linescore.isTopInning).equals(false)
    expect([count(nextHalf), playCount(nextHalf)]).deep.equals(['1-1', '1-1'])
    // The batter an end of the half keeps comes back at the start count.
    const kept = after(nextHalf, ball, endHalf)
    expect(kept.liveData.linescore.isTopInning).equals(true)
    expect([count(kept), playCount(kept)]).deep.equals(['1-1', '1-1'])

    expect(count(game())).equals('0-0')
    expect(count(gameUnder(rulesFor('baseball')))).equals('0-0')
  })

  it('replays the stored plays to the same count', function () {
    const start = gameUnder(IPRIDE_C)
    const scored = score(start, [
      strike,
      strike,
      close,
      ball,
      ball,
      ball,
      close,
      ball
    ])
    expect(count(scored.state)).equals('2-1')
    const replayed = replayPlays(
      { plays: scored.plays, currentPlay: scored.current },
      contextOf(start, IPRIDE_C)
    )
    expect(replayed.problems).deep.equals([])
    expect(count(replayed.state)).equals('2-1')
    expect(replayed.state).deep.equals(scored.state)
  })

  it('leaves the events End Game keeps over an unresolved ball in play at the start count', function () {
    const walked = after(gameUnder(IPRIDE_C), ball, ball, ball, close)
    const ended = after(
      walked,
      ball,
      { type: 'runnerMovement', runner: 1, to: 'home', reason: 'Other' },
      { type: 'ballInPlay', contact: 'swing' },
      { type: 'gameFlow', kind: 'endGame' }
    )
    expect(ended.final).equals(true)
    const filed = ended.liveData.plays.allPlays.at(-1)!
    expect(filed.playEvents.some(event => event.isPitch)).equals(false)
    expect(filed.playEvents.length).greaterThan(0)
    for (const event of filed.playEvents)
      expect([event.count.balls, event.count.strikes]).deep.equals([1, 1])
    expect(count(ended)).equals('1-1')
  })
})

describe('the start count after plays scored elsewhere', function () {
  /** Documents of plays without a TeamStation record, naming the kit's batters. */
  function documents(): GumboPlay[] {
    const doc = (
      atBatIndex: number,
      batter: number,
      eventType: string,
      outs: number,
      runners: Array<{ id: number; end: string; isOut?: boolean }>
    ): GumboPlay =>
      asGumboPlay({
        about: { atBatIndex, inning: 1, halfInning: 'top' },
        result: { eventType, awayScore: 0, homeScore: 0 },
        count: { outs },
        matchup: { batter: { id: batter } },
        runners: runners.map(runner => ({
          details: { runner: { id: runner.id } },
          movement: { end: runner.end, isOut: runner.isOut ?? false }
        }))
      })
    return [
      doc(0, 1, 'single', 0, [{ id: 1, end: '1B' }]),
      doc(1, 2, 'field_out', 1, [{ id: 2, end: '1B', isOut: true }])
    ]
  }

  it('stands at the start count for the next batter, and scores on from it', function () {
    const start = gameUnder(IPRIDE_C)
    const context = contextOf(start, IPRIDE_C)
    const plays = documents()
    const replayed = replayPlays({ plays, currentPlay: null }, context)
    expect(replayed.derived).equals(2)
    expect(count(replayed.state)).equals('1-1')
    expect(replayed.state.liveData.plays.currentPlay!.matchup.batter.id).equals(
      3
    )
    expect(playCount(replayed.state)).equals('1-1')

    // Scoring on: the logged play's first action sees 1-1, and it ends 2-1.
    const next = score(replayed.state, [ball])
    const seen: string[] = []
    const carried = replayPlays(
      { plays, currentPlay: next.current },
      context,
      undefined,
      state => seen.push(count(state))
    )
    expect(carried.problems).deep.equals([])
    expect(seen).deep.equals(['1-1'])
    expect(count(carried.state)).equals('2-1')

    const baseball = gameUnder(rulesFor('baseball'))
    const derived = replayPlays(
      { plays, currentPlay: null },
      contextOf(baseball, rulesFor('baseball'))
    )
    expect(count(derived.state)).equals('0-0')
  })
})

describe('the walk and the strikeout', function () {
  it('walks on the game’s balls and strikes out on its strikes', function () {
    const three = after(
      gameUnder(rulesFor('baseball', { ballsForWalk: 3 })),
      ball,
      ball,
      ball
    )
    expect(three.pending?.outcome).equals('Walk')
    expect(three.liveData.plays.currentPlay!.result.eventType).equals('walk')
    const two = after(
      gameUnder(rulesFor('baseball', { strikesForOut: 2 })),
      strike,
      strike
    )
    expect(two.pending?.outcome).equals('Strikeout')
    expect(outs(two)).equals(1)
  })

  it('takes a dropped third strike at the game’s last strike', function () {
    const twoStrikes = gameUnder(
      rulesFor('baseball', { strikesForOut: 2, droppedThirdStrike: true })
    )
    expect(playEligibility(twoStrikes, 'Dropped Third Strike')).equals(
      'Requires two strikes and first empty or two outs'
    )
    const one = after(twoStrikes, strike)
    expect(playEligibility(one, 'Dropped Third Strike')).equals(undefined)
    const dropped = after(one, { type: 'result', eventType: 'strikeout' })
    expect(dropped.liveData.linescore.strikes).equals(2)
    const play = dropped.liveData.plays.currentPlay!
    expect(play.count.strikes).equals(2)
    expect(play.playEvents.at(-1)!.count.strikes).equals(2)
    expect(play.playEvents.at(-1)!.details.description).equals(
      'Dropped Third Strike'
    )
  })
})

describe('a foul with two strikes', function () {
  it('adds a strike below two strikes, and strikes the batter out at two under foul-out', function () {
    const start = gameUnder(FOUL_OUT)
    expect(count(start)).equals('1-1')
    const one = after(start, foul)
    expect(count(one)).equals('1-2')
    expect(outs(one)).equals(0)
    const scored = score(start, [foul, foul, close])
    const out = scored.state.liveData.plays.allPlays[0]
    expect(outs(scored.state)).equals(1)
    expect(out.result.eventType).equals('strikeout')
    expect(out.playEvents.at(-1)!.details.code).equals('F')
    expect(out.source.teamstation.foulOut).equals(true)
    expect(out.source.teamstation).not.have.property('ownBall')

    const stored = scored.plays[0]
    expect(stored.result.eventType).equals('strikeout')
    expect(
      (stored.teamStation as { detail?: Record<string, unknown> }).detail
    ).include({ foulOut: true })
    expect(gumboViolations(stored)).deep.equals([])
  })

  it('uses the courtesy fouls the game gives, then strikes the batter out', function () {
    const twoStrikes = after(gameUnder(IPRIDE_C), strike)
    expect(count(twoStrikes)).equals('1-2')
    expect(courtesy(twoStrikes)).equals(0)
    const used = after(twoStrikes, foul)
    expect(count(used)).equals('1-2')
    expect(courtesy(used)).equals(1)
    expect(outs(used)).equals(0)
    const out = after(used, foul)
    expect(outs(out)).equals(1)
    expect(out.pending?.outcome).equals('Strikeout')
    expect(out.liveData.plays.currentPlay!.source.teamstation.foulOut).equals(
      true
    )

    const two = after(
      gameUnder(rulesFor('ipride.C', { twoStrikeFoul: { courtesyFouls: 2 } })),
      strike,
      foul,
      foul
    )
    expect(courtesy(two)).equals(2)
    expect(outs(two)).equals(0)
    expect(outs(after(two, foul))).equals(1)
  })

  it('gives each new batter his own courtesy fouls', function () {
    const used = after(gameUnder(IPRIDE_C), strike, foul)
    expect(courtesy(used)).equals(1)
    const walked = after(used, ball, ball, ball, close)
    expect(courtesy(walked)).equals(0)
    const nextHalf = after(
      after(walked, strike, foul),
      strike,
      close,
      strike,
      strike,
      close,
      strike,
      strike,
      close
    )
    expect(nextHalf.liveData.linescore.isTopInning).equals(false)
    expect(courtesy(nextHalf)).equals(0)
  })

  it('keeps the courtesy foul through a pinch hitter and an override within the appearance', function () {
    const used = after(gameUnder(IPRIDE_C), strike, foul)
    const pinch = after(
      used,
      {
        type: 'lineup',
        kind: 'addPlayer',
        side: 'away',
        player: 19,
        name: 'Pinch Hitter'
      },
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 19,
        replaces: 1
      }
    )
    expect(pinch.liveData.linescore.offense.batter?.id).equals(19)
    expect(courtesy(pinch)).equals(1)
    const corrected = after(used, {
      type: 'gameFlow',
      kind: 'override',
      balls: 2,
      strikes: 2
    })
    expect(count(corrected)).equals('2-2')
    expect(courtesy(corrected)).equals(1)
    const otherHalf = after(used, {
      type: 'gameFlow',
      kind: 'override',
      top: false,
      batter: 10,
      pitcher: 1,
      balls: 1,
      strikes: 2
    })
    expect(otherHalf.liveData.linescore.isTopInning).equals(false)
    expect(count(otherHalf)).equals('1-2')
    expect(courtesy(otherHalf)).equals(0)
  })

  it('keeps the courtesy count in a kept game', function () {
    const used = after(gameUnder(IPRIDE_C), strike, foul)
    const kept = asGameState(copyState(used))
    expect(kept.liveData.linescore.courtesyFoulsUsed).equals(1)
    expect(kept).deep.equals(used)
    // A kept game without the count has used none.
    const twoStrikes = asGameState(
      copyState(after(gameUnder(IPRIDE_C), strike))
    )
    delete twoStrikes.liveData.linescore.courtesyFoulsUsed
    const fouled = after(twoStrikes, foul)
    expect(courtesy(fouled)).equals(1)
    expect(outs(fouled)).equals(0)
  })

  it('keeps no courtesy count in a baseball game', function () {
    const has = (state: GameState): boolean =>
      'courtesyFoulsUsed' in state.liveData.linescore
    const start = game()
    expect(has(start)).equals(false)
    const fouled = after(start, strike, strike, foul, foul)
    expect(count(fouled)).equals('0-2')
    expect(has(fouled)).equals(false)
    const walked = after(fouled, ball, ball, ball, ball, close)
    expect(has(walked)).equals(false)
    const corrected = after(walked, {
      type: 'gameFlow',
      kind: 'override',
      top: false,
      batter: 10,
      pitcher: 1
    })
    expect(has(corrected)).equals(false)
    const scored = score(start, [
      strike,
      strike,
      foul,
      ball,
      ball,
      ball,
      ball,
      close
    ])
    const replayed = replayPlays(
      { plays: scored.plays, currentPlay: scored.current },
      contextOf(start, rulesFor('baseball'))
    )
    expect(has(replayed.state)).equals(false)
    expect(has(asGameState(copyState(scored.state)))).equals(false)
  })
})

describe('a foul tip and a foul bunt with two strikes', function () {
  it('takes a foul tip as strike three, using no courtesy foul', function () {
    const out = after(gameUnder(IPRIDE_C), strike, pitch('T'))
    expect(outs(out)).equals(1)
    expect(courtesy(out)).equals(0)
    expect(
      out.liveData.plays.currentPlay!.source.teamstation
    ).not.have.property('foulOut')
  })

  it('takes a foul bunt as strike three only where the rules make it one', function () {
    expect(outs(after(game(), strike, strike, pitch('L')))).equals(1)
    expect(outs(after(gameUnder(IPRIDE_C), strike, pitch('L')))).equals(1)
    const kept = after(
      gameUnder(rulesFor('ipride.C', { foulBuntOut: false })),
      strike,
      foul,
      pitch('L')
    )
    expect(outs(kept)).equals(0)
    expect(count(kept)).equals('1-2')
    expect(courtesy(kept)).equals(1)
    expect(
      kept.liveData.plays.currentPlay!.playEvents.at(-1)!.details.code
    ).equals('L')
  })
})

describe('an override of the count', function () {
  const draft = (state: GameState, change: Partial<Override>): Override => ({
    ...overrideOf(state),
    ...change
  })

  it('stays short of baseball’s walk and strikeout', function () {
    const state = game()
    expect(
      applyOverride(state, draft(state, { balls: 3, strikes: 2 })).error
    ).equals(undefined)
    for (const change of [{ balls: 4 }, { strikes: 3 }, { outs: 3 }])
      expect(applyOverride(state, draft(state, change)).error).equals(
        'Use whole numbers: inning 1 or higher, scores 0 or higher, balls 0–3, strikes 0–2, outs 0–2.'
      )
  })

  it('stays short of the game’s own walk and strikeout', function () {
    const state = gameUnder(
      rulesFor('baseball', { ballsForWalk: 3, strikesForOut: 2 })
    )
    expect(
      applyOverride(state, draft(state, { balls: 2, strikes: 1 })).error
    ).equals(undefined)
    for (const change of [{ balls: 3 }, { strikes: 2 }]) {
      const error = applyOverride(state, draft(state, change)).error
      expect(error).equals(
        'Use whole numbers: inning 1 or higher, scores 0 or higher, balls 0–2, strikes 0–1, outs 0–2.'
      )
      expect(error).includes('balls 0–2, strikes 0–1')
    }
  })
})

describe('the tie-breaker setup', function () {
  it('waits for the start count before the half inning starts', function () {
    const start = gameUnder(IPRIDE_C)
    expect(tiebreakerSetupError(start)).equals(undefined)
    expect(tiebreakerSetupError(after(start, ball))).equals(
      'Available only before the half inning starts'
    )
  })
})

describe('the shared count of one pitch', function () {
  const baseball = PRESETS.baseball.rules
  const iprideC = PRESETS['ipride.C'].rules

  it('changes nothing it is given, and reports the courtesy foul it would use', function () {
    const count = { strikes: 2, courtesyFoulsUsed: 0 }
    expect(countAfterPitch(count, 'F', iprideC)).deep.equals({
      add: null,
      courtesyFoulUsed: true
    })
    expect(count).deep.equals({ strikes: 2, courtesyFoulsUsed: 0 })
    expect(
      countAfterPitch({ strikes: 2, courtesyFoulsUsed: 1 }, 'F', iprideC)
    ).deep.equals({ add: 'strike', detail: 'foulOut' })
  })

  it('counts baseball as it always has', function () {
    expect(countAfterPitch({ strikes: 0 }, 'B', baseball)).deep.equals({
      add: 'ball'
    })
    expect(countAfterPitch({ strikes: 1 }, 'F', baseball)).deep.equals({
      add: 'strike'
    })
    expect(countAfterPitch({ strikes: 2 }, 'F', baseball)).deep.equals({
      add: null
    })
    expect(countAfterPitch({ strikes: 2 }, 'T', baseball)).deep.equals({
      add: 'strike'
    })
    expect(countAfterPitch({ strikes: 2 }, 'L', baseball)).deep.equals({
      add: 'strike'
    })
  })
})
