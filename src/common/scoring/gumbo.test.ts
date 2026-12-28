import { readFileSync } from 'node:fs'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  finalGame,
  importedThenReopenedGame,
  importedThenScoredGame,
  inProgressGame,
  replayContext
} from '../../test/replayGameFixture'
import {
  after,
  ball,
  endHalf,
  F,
  game,
  strike,
  TEAMS
} from '../../test/scoringGames'
import { asCurrentPlay, asGumboPlay, type GumboPlay } from '../gumboPlay'
import { userIdOfGumbo } from '../userId'
import type { ScoringAction } from './actions'
import { applyAction } from './apply'
import { comparablePlay } from './comparable'
import { currentDocumentOf, documentOf } from './document'
import { BASEBALL_GAME_RULES } from './gameRules'
import {
  actionForReplay,
  FINAL_INDEX,
  foldCurrentPlay,
  foldFinal,
  foldPlay,
  playFolder,
  recordOf,
  replayPlay,
  replayPlays,
  replayStart,
  type Segment,
  segmentAfter,
  storedRecordOf
} from './gumbo'
import {
  halfOutcomes,
  leftOnBase,
  lineScore,
  ordinal,
  withHalfOuts
} from './linescore'
import { addPlayer, newSetup } from './lineup'
import { appearedBySide, appearedIn } from './rosterAvailability'
import { copyGame, copyState, type GameState, setupOf } from './state'

/**
 * Scores a list of actions the way a session does: each completed play is
 * folded with the setup before its first action and the actions that made
 * it, and whatever is left is the current play.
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
      plays.push(
        foldPlay(applied.state, play, {
          ...done,
          startTime: '2026-09-25T10:00:00Z'
        })
      )
    segment = split.current
    if (applied.state.final) {
      plays.push(foldFinal(applied.state, segment))
      segment = { setupBefore: setupOf(applied.state), actions: [] }
    }
    state = applied.state
  }
  return {
    state,
    plays,
    current: foldCurrentPlay(state, state.liveData.plays.currentPlay, segment)
  }
}

interface Credited {
  eventType: string
  label: string
}
function credited(play: GumboPlay): Credited[] {
  return (play.credits ?? []) as unknown as Credited[]
}
function labels(play: GumboPlay): string[] {
  return credited(play).map(credit => credit.label)
}

const context = {
  gamePk: 'g1',
  teams: TEAMS,
  setup: setupOf(game()),
  rules: BASEBALL_GAME_RULES
}

function rostered(): GameState {
  const setup = newSetup(TEAMS, {
    away: Array.from({ length: 9 }, (_, i) => ({
      userId: userIdOfGumbo(1 + i),
      gumboId: 1 + i,
      shortName: `Away ${i + 1}`
    })),
    home: Array.from({ length: 8 }, (_, i) => ({
      userId: userIdOfGumbo(10 + i),
      gumboId: 10 + i,
      shortName: `Home ${i + 1}`
    }))
  })
  const state = after(game(), { type: 'lineup', kind: 'roster', setup })
  addPlayer(state, 'home', 18, 'Player 9', '9')
  state.liveData.boxscore.teams.home.battingOrder.push(18)
  state.liveData.boxscore.teams.home.defense.RF = 18
  return state
}

const inning: ScoringAction[] = [
  { type: 'pitch', call: 'B' },
  {
    type: 'ballInPlay',
    contact: 'swing',
    fielder: 14,
    launchAngle: 12,
    location: { x: 3, z: -50 }
  },
  { type: 'result', eventType: 'single' },
  { type: 'lineup', kind: 'batterSide', batSide: 'L' },
  { type: 'pitch', call: 'C' },
  { type: 'ballInPlay', contact: 'swing', fielder: 14 },
  { type: 'result', eventType: 'field_out' },
  {
    type: 'runnerMovement',
    runner: 2,
    to: '1B',
    out: true,
    fielders: [14, 12]
  },
  {
    type: 'runnerMovement',
    runner: 1,
    to: '2B',
    out: true,
    fielders: [14, 13]
  },
  { type: 'pitch', call: 'S' },
  { type: 'pitch', call: 'S' },
  { type: 'pitch', call: 'S' },
  { type: 'gameFlow', kind: 'closePlay' }
]

describe('folding a play for the server', function () {
  it('keeps persistent identities for rostered players and game guests', function () {
    const start = rostered()
    const scored = score(start, inning.slice(0, 3))
    const current = scored.current as unknown as {
      about: unknown
      matchup: {
        batter: { id?: number; fullName: string }
        pitcher: { id?: number }
      }
      runners: Array<{
        details: { runner: { id?: number } }
        credits: Array<{ player: { id?: number } }>
      }>
    }
    expect(current.about).includes({ isComplete: false, atBatIndex: 0 })
    expect(current).not.to.have.property('result')
    expect(current.matchup.batter).deep.equals({ id: 1, fullName: 'Away 1' })
    expect(current.matchup.pitcher).deep.equals({
      id: 10,
      fullName: 'Home 1'
    })
    // The home side had eight: the ninth, playing right field, was made up.
    const madeUp = start.liveData.boxscore.teams.home.defense.RF!
    expect(start.gameData.players[madeUp].id).equals(18)
    const folded = foldCurrentPlay(
      start,
      {
        ...copyState(start.liveData.plays.currentPlay!),
        matchup: {
          ...start.liveData.plays.currentPlay!.matchup,
          pitcher: { id: madeUp, fullName: 'Player 9' }
        }
      },
      { setupBefore: setupOf(start), actions: [] }
    )
    expect(
      (folded as unknown as { matchup: { pitcher: unknown } }).matchup.pitcher
    ).deep.equals({ id: 18, fullName: 'Player 9' })
    expect(asCurrentPlay(scored.current)).deep.equals(scored.current)
  })

  it('folds a completed play Gumbo accepts, with its setup, its actions and its credits', function () {
    const scored = score(rostered(), [
      ...inning.slice(0, 3),
      { type: 'pitch', call: 'B' }
    ])
    const [single] = scored.plays
    expect(asGumboPlay(copyState(single))).deep.equals(single)
    expect(single.about).includes({
      atBatIndex: 0,
      isComplete: true,
      startTime: '2026-09-25T10:00:00Z'
    })
    expect(single.result).includes({ eventType: 'single', event: 'Single' })
    const record = recordOf(single, TEAMS)!
    expect(record.actions).deep.equals(inning.slice(0, 3))
    expect(record.setupBefore.sides.away.battingIndex).equals(0)
    expect(single.credits).deep.equals([
      {
        eventType: 'single',
        label: 'Single: Away 1',
        teamId: 'away',
        creditUserId: 1,
        credit: { name: 'Away 1', role: 'batter', position: null },
        head: 'Single',
        assists: [],
        assistWord: 'from'
      }
    ])
    const runner = (
      single.runners as unknown as Array<{ credits: unknown[] }>
    )[0]
    expect(runner.credits).deep.equals([
      {
        player: { id: 14, fullName: 'Home 5' },
        position: {
          code: '6',
          name: 'Shortstop',
          type: 'Infielder',
          abbreviation: 'SS'
        },
        credit: 'f_fielded_ball'
      }
    ])
  })

  it('credits the fielders on an out, the pitcher on a strikeout, and a runner who scored', function () {
    const scored = score(game(), inning)
    const [, dp, k] = scored.plays
    expect(dp.result.eventType).equals('grounded_into_double_play')
    expect(labels(dp)).deep.equals([
      'Out at 1st: Player 3 (1B) from Player 5 (SS)',
      'Out at 2nd: Player 4 (2B) from Player 5 (SS)'
    ])
    expect(labels(k)).deep.equals(['Strikeout: Player 1'])
    const hr = score(game(), [
      { type: 'result', eventType: 'home_run' },
      { type: 'gameFlow', kind: 'closePlay' }
    ]).plays[0]
    expect(credited(hr).map(c => c.eventType)).deep.equals(['home_run', 'run'])
    expect(hr.about.isScoringPlay).equals(true)
    const steal = score(game(), [
      { type: 'result', eventType: 'single' },
      { type: 'pitch', call: 'B' },
      { type: 'baseRunning', kind: 'steal', runner: 1 },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'gameFlow', kind: 'closePlay' }
    ]).plays[1]
    expect(labels(steal)).deep.equals([
      'Walk: Player 2',
      'Stolen base: Player 1'
    ])
  })

  it('keeps the running events and their credits when End Game omits their pitches', function () {
    const actions: ScoringAction[] = [
      { type: 'result', eventType: 'double' },
      { type: 'gameFlow', kind: 'closePlay' },
      ball,
      {
        type: 'batteryEvent',
        kind: 'wild_pitch',
        advances: [{ runner: 1, to: '3B' }]
      },
      { type: 'baseRunning', kind: 'steal', runner: 1, to: 'home' },
      { type: 'ballInPlay', contact: 'swing', launchAngle: 35, fielder: F.CF },
      { type: 'gameFlow', kind: 'endGame' }
    ]
    const { state, plays } = score(game(), actions)
    const kept = plays[1]
    expect(kept.pitchIndex).deep.equals([])
    expect(kept.runners?.map(runner => runner.details?.playIndex)).deep.equals([
      0, 1
    ])
    expect(kept.runners?.[1].details).includes({
      isScoringEvent: true,
      earned: true
    })
    expect(kept.runners?.[1].details?.responsiblePitcher).deep.equals({
      id: F.P
    })
    expect(credited(kept).map(credit => credit.eventType)).deep.equals([
      'run',
      'stolen_base'
    ])
    const play = state.liveData.plays.allPlays[1]
    expect(play.hitData).equals(undefined)
    expect(play.source.teamstation.contactKind).equals(undefined)
    expect(play.source.teamstation.runnerActions![0].pitchReference).equals(
      undefined
    )
    expect(plays.at(-1)!.result.awayScore).equals(1)
  })

  it('files the caught stealing as an out when a later steal of home preserves the interrupted play', function () {
    const { plays } = score(game(), [
      { type: 'result', eventType: 'manual_placement', base: '3B' },
      { type: 'gameFlow', kind: 'closePlay' },
      { type: 'result', eventType: 'hit_by_pitch' },
      { type: 'gameFlow', kind: 'closePlay' },
      {
        type: 'baseRunning',
        kind: 'caught_stealing',
        runner: 2,
        to: '2B',
        fielders: [F.C, F.SS]
      },
      { type: 'baseRunning', kind: 'steal', runner: 1, to: 'home' },
      { type: 'ballInPlay', contact: 'swing' },
      { type: 'gameFlow', kind: 'endGame' }
    ])
    const running = plays[2]
    expect(running.result).includes({
      eventType: 'caught_stealing_2b',
      isOut: true,
      awayScore: 1
    })
    expect(running.runners).has.length(2)
    expect(running.runners?.[0].movement).includes({ isOut: true })
    expect(running.runners?.[1].movement).includes({ isOut: false })
    expect(running.runners?.[1].details?.isScoringEvent).equals(true)
  })

  it('drops a runner’s out and a fielding error on a wholly omitted appearance', function () {
    const { state, plays } = score(game(), [
      { type: 'result', eventType: 'single' },
      { type: 'gameFlow', kind: 'closePlay' },
      {
        type: 'runnerMovement',
        runner: 1,
        to: '2B',
        reason: 'Fielding Error',
        error: F.SS
      },
      {
        type: 'baseRunning',
        kind: 'caught_stealing',
        runner: 1,
        to: '3B',
        fielders: [F.C, F['3B']]
      },
      { type: 'ballInPlay', contact: 'swing' },
      { type: 'gameFlow', kind: 'endGame' }
    ])
    expect(plays.map(play => play.result.eventType)).deep.equals([
      'single',
      'final_score'
    ])
    expect(state.liveData.linescore.teams.home.errors).equals(0)
    expect(state.liveData.linescore.outs).equals(0)
  })

  it('ends the game with its final score at index 9999', function () {
    const scored = score(game(), [
      { type: 'result', eventType: 'home_run' },
      { type: 'gameFlow', kind: 'endGame' }
    ])
    const final = scored.plays.at(-1)!
    expect(final.about.atBatIndex).equals(FINAL_INDEX)
    expect(final.result).includes({
      eventType: 'final_score',
      awayScore: 1,
      homeScore: 0
    })
    expect(storedRecordOf(final)!.actions).deep.equals([
      { type: 'gameFlow', kind: 'endGame' }
    ])
  })

  it('folds the place of an appearance whose batter is on base', function () {
    const state = game()
    state.liveData.plays.currentPlay = null
    const folded = foldCurrentPlay(state, null, {
      setupBefore: setupOf(state),
      actions: []
    })
    expect(folded.about).deep.equals({
      atBatIndex: 0,
      inning: 1,
      halfInning: 'top',
      isTopInning: true,
      isComplete: false,
      hasOut: false,
      hasReview: false
    })
  })
})

describe('one folder for all of a state’s documents', function () {
  this.timeout(20000)

  it('gives each play the document a folder of its own does, after every action (U8)', async function () {
    const stored = await importedThenReopenedGame()
    const imported = new Set(
      stored.plays
        .filter(play => storedRecordOf(play) == null)
        .map(play => play.about.atBatIndex)
    )
    expect(imported.size).above(2)
    const reopened = stored.currentPlay!.about.atBatIndex
    const changes = new Set<string>()
    let open = 0
    const { problems } = replayPlays(stored, replayContext(), state => {
      const { allPlays, currentPlay } = state.liveData.plays
      const stamp = { setupBefore: setupOf(state), actions: [] }
      const native = allPlays.filter(
        play => !imported.has(play.about.atBatIndex)
      )
      const folder = playFolder(state)
      const together = [
        ...native.map(play => folder.play(play, stamp)),
        ...(currentPlay == null ? [] : [folder.current(currentPlay, stamp)])
      ]
      expect(together).deep.equals([
        ...native.map(play => documentOf(state, play, stamp)),
        ...(currentPlay == null
          ? []
          : [currentDocumentOf(state, currentPlay, stamp)])
      ])
      if (currentPlay?.about.atBatIndex === reopened) open++
      for (const document of together)
        for (const event of (document.playEvents ?? []) as Array<{
          isSubstitution?: boolean
          details?: { eventType?: string }
        }>)
          if (event.isSubstitution === true)
            changes.add(event.details?.eventType ?? '')
    })
    expect(problems).deep.equals([])
    expect([...changes]).includes.members([
      'pitching_substitution',
      'offensive_substitution'
    ])
    expect(open).above(2)
  })
})

describe('reading a game back', function () {
  it('rebuilds the state the actions made, including the at-bat in progress', function () {
    const actions = [
      ...inning.slice(0, 9),
      { type: 'pitch', call: 'B' } as const
    ]
    const scored = score(game(), actions)
    const replayed = replayPlays(
      { plays: scored.plays, currentPlay: scored.current },
      context
    )
    expect(replayed.problems).deep.equals([])
    expect(replayed.state).deep.equals(scored.state)
    expect(replayed.derived).equals(0)
    expect(replayed.segments.map(s => s.actions.length)).deep.equals([3, 6, 1])
  })

  it('keeps the same batter when a half ends on a steal', function () {
    const closePlay: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
    const walked: ScoringAction[] = [ball, ball, ball, ball, closePlay]
    const scored = score(game(), [
      ...walked,
      ...walked,
      ball,
      { type: 'baseRunning', kind: 'steal', runner: 1, to: '3B' },
      { type: 'baseRunning', kind: 'steal', runner: 1, to: 'home' },
      endHalf
    ])
    const saved = scored.plays.at(-1)!
    expect(saved.result.eventType).equals('stolen_base_home')
    expect(saved.result.awayScore).equals(1)
    expect(
      (saved.runners ?? []).map(runner => {
        const movement = runner.movement as
          { end?: unknown; isOut?: unknown } | undefined
        return [movement?.end, runner.details?.eventType, movement?.isOut]
      })
    ).deep.equals([
      ['3B', 'stolen_base_3b', false],
      ['score', 'stolen_base_home', false]
    ])
    expect(storedRecordOf(saved)!.actions.at(-1)).deep.equals(endHalf)
    const replayed = replayPlays(
      { plays: scored.plays, currentPlay: scored.current },
      context
    )
    expect(replayed.problems).deep.equals([])
    expect(replayed.state.liveData.linescore.teams.away.runs).equals(1)
    expect(replayed.state.liveData.boxscore.teams.away.battingIndex).equals(
      scored.state.liveData.boxscore.teams.away.battingIndex
    )
    expect(replayed.state.liveData.plays.currentPlay!.matchup.batter.id).equals(
      scored.state.liveData.plays.currentPlay!.matchup.batter.id
    )
  })

  it('replays an older end of the half as it was scored', function () {
    const closePlay: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
    const olderEndHalf: ScoringAction = { type: 'gameFlow', kind: 'endHalf' }
    const walked: ScoringAction[] = [ball, ball, ball, ball, closePlay]
    const struckOut: ScoringAction[] = [strike, strike, strike, closePlay]
    // The older engine dropped the interrupted at-bat, so its actions lead
    // the record of the next play scored.
    const scored = score(game(), [
      ...walked,
      ...walked,
      ball,
      { type: 'baseRunning', kind: 'steal', runner: 1, to: 'home' },
      olderEndHalf,
      ...struckOut,
      ...struckOut,
      ...struckOut,
      ...struckOut
    ])
    expect(scored.plays.map(play => play.about.atBatIndex)).deep.equals([
      0, 1, 2, 3, 4, 5
    ])
    expect(storedRecordOf(scored.plays[2])!.actions).deep.includes(olderEndHalf)
    const replayed = replayPlays(
      { plays: scored.plays, currentPlay: scored.current },
      context
    )
    expect(replayed.problems).deep.equals([])
    expect(replayed.state).deep.equals(scored.state)
    expect(replayed.segments.map(s => s.atBatIndex)).deep.equals([
      0, 1, 2, 3, 4, 5, 6
    ])
  })

  it('applies a substitution once, and keeps the order where the game left it', function () {
    let state = game()
    const actions: ScoringAction[] = []
    const push = (...more: ScoringAction[]): void => {
      actions.push(...more)
    }
    push(
      { type: 'result', eventType: 'single' },
      { type: 'result', eventType: 'single' }
    )
    push(
      {
        type: 'lineup',
        kind: 'addPlayer',
        player: 19,
        side: 'away',
        name: 'Pinch'
      },
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 19,
        replaces: 3
      },
      { type: 'result', eventType: 'single' },
      { type: 'pitch', call: 'C' }
    )
    const scored = score(state, actions)
    state = scored.state
    const replayed = replayPlays(
      { plays: scored.plays, currentPlay: scored.current },
      context
    )
    expect(replayed.state).deep.equals(state)
    const away = replayed.state.liveData.boxscore.teams.away
    expect(away.battingOrder.filter(id => id === 19)).length(1)
    expect(away.battingOrder).not.to.include(3)
    expect(replayed.state.liveData.linescore.offense.batter!.id).equals(4)
  })

  it('keeps a pinch runner who keeps the batting order, stored and replayed (U4)', function () {
    const runner: ScoringAction = {
      type: 'lineup',
      kind: 'runner',
      side: 'away',
      base: '1B',
      player: 19
    }
    const scored = score(game(), [
      {
        type: 'lineup',
        kind: 'addPlayer',
        player: 19,
        side: 'away',
        name: 'Freeman'
      },
      ...inning.slice(0, 3),
      runner,
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'gameFlow', kind: 'closePlay' }
    ])
    const [, walk] = scored.plays
    const stored = (
      (walk.playEvents ?? []) as Array<{ details: { eventType?: string } }>
    ).map(event => event.details.eventType)
    expect(stored[0]).equals('ts_courtesy_runner')
    const replayed = replayPlays(
      { plays: scored.plays, currentPlay: scored.current },
      context
    )
    expect(replayed.problems).deep.equals([])
    expect(replayed.state).deep.equals(scored.state)
    expect(replayed.state.liveData.linescore.offense.first?.id).equals(2)
    expect(replayed.state.liveData.linescore.offense.second?.id).equals(19)
    expect(
      replayed.state.liveData.boxscore.teams.away.battingOrder
    ).deep.equals([1, 2, 3, 4, 5, 6, 7, 8, 9])
    // The record keeps the action, which the replay applies again.
    expect(replayed.segments[1].actions[0]).deep.equals(runner)
  })

  it('rebuilds a lineup set before the first pitch from the current play alone', function () {
    const scored = score(game(), [
      {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'away',
        order: [9, 8, 7, 6, 5, 4, 3, 2, 1]
      },
      {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'away',
        order: [2, 1, 3, 4, 5, 6, 7, 8, 9]
      }
    ])
    expect(scored.plays).length(0)
    const replayed = replayPlays(
      { plays: [], currentPlay: scored.current },
      context
    )
    expect(replayed.state.liveData.boxscore.teams.away.battingOrder[0]).equals(
      2
    )
  })

  it('replays a saved ball in play whose launch angle is out of range, without it', function () {
    // An old record may hold any number: the game still opens.
    const scored = score(game(), [
      { type: 'pitch', call: 'B' },
      {
        type: 'ballInPlay',
        contact: 'swing',
        fielder: 14,
        launchAngle: -120,
        launchAngleDragged: true
      },
      { type: 'result', eventType: 'single' },
      { type: 'pitch', call: 'C' }
    ])
    const replayed = replayPlays(
      { plays: scored.plays, currentPlay: scored.current },
      context
    )
    expect(replayed.problems).deep.equals([])
    expect(replayed.state).deep.equals(scored.state)
    const play = replayed.state.liveData.plays.allPlays[0]
    expect(play.hitData).not.have.property('launchAngle')
    expect(play.source.teamstation).not.have.property('launchAngle')
    expect(play.source.teamstation).not.have.property('launchAngleSet')
    expect(play.source.teamstation).not.have.property('trajectory')
  })

  it('replays a saved pitch whose speed or zone is out of range, without it', function () {
    const scored = score(game(), [
      { type: 'pitch', call: 'B', speed: 300, zone: 42 },
      {
        type: 'ballInPlay',
        contact: 'swing',
        fielder: 14,
        speed: 84.5,
        zone: 10,
        pitchLocation: { height: 'high', side: 'inside', inZone: true },
        pitchType: 'sinker'
      },
      { type: 'result', eventType: 'single' },
      { type: 'pitch', call: 'C', zone: 99, speed: 70 }
    ])
    const replayed = replayPlays(
      { plays: scored.plays, currentPlay: scored.current },
      context
    )
    expect(replayed.problems).deep.equals([])
    expect(replayed.state).deep.equals(scored.state)
    const pitches = (play: {
      playEvents: Array<{ pitchData?: unknown }>
    }): unknown[] => play.playEvents.map(event => event.pitchData)
    expect(pitches(replayed.state.liveData.plays.allPlays[0])).deep.equals([
      undefined,
      {
        startSpeed: 84.5,
        zone: 1,
        location: { height: 'high', side: 'inside', inZone: true }
      }
    ])
    expect(pitches(replayed.state.liveData.plays.currentPlay!)).deep.equals([
      { startSpeed: 70 }
    ])
    // The kind of pitch replays with it.
    expect(
      replayed.state.liveData.plays.allPlays[0].playEvents[1].details.type
    ).deep.equals({ code: 'SI', description: 'Sinker' })
  })

  it('reads each stored record once, and no record from one that is not an object', function () {
    const scored = score(game(), inning)
    const play = scored.plays[0]
    expect(storedRecordOf(play)).not.equals(null)
    expect(storedRecordOf(play)).equals(storedRecordOf(play))
    expect(storedRecordOf({ ...play, teamStation: 'version 1' })).equals(null)
    expect(storedRecordOf({ ...play, teamStation: { version: 2 } })).equals(
      null
    )
  })

  it('takes what the server writes on a play in its stride', function () {
    const scored = score(game(), inning)
    const stored = withHalfOuts(scored.plays).map(play => {
      const copy = copyState(play) as GumboPlay & { source?: unknown }
      copy.credits = copy.credits?.map(credit => ({
        ...credit,
        teamId: 'team-away'
      }))
      delete copy.source
      return copy
    })
    expect(stored.at(-1)!.about.halfOuts).equals(3)
    const replayed = replayPlays(
      { plays: stored, currentPlay: scored.current },
      context
    )
    expect(replayed.state).deep.equals(scored.state)
    expect(stored.map(comparablePlay)).deep.equals(
      scored.plays.map(comparablePlay)
    )
  })

  it('reopens a play an undo took back, from the current play', function () {
    const scored = score(game(), [
      { type: 'pitch', call: 'B' },
      { type: 'result', eventType: 'double' },
      { type: 'pitch', call: 'B' }
    ])
    // Undo back into play 0: its completed row stays until it closes again.
    const reopened = score(game(), [
      { type: 'pitch', call: 'B' },
      { type: 'result', eventType: 'double' }
    ])
    const replayed = replayPlays(
      { plays: scored.plays, currentPlay: reopened.current },
      context
    )
    expect(replayed.state.liveData.plays.allPlays).length(0)
    expect(replayed.state.pending?.outcome).equals('Double')
    expect(replayed.segments).deep.equals([
      {
        atBatIndex: 0,
        actions: [
          { type: 'pitch', call: 'B' },
          { type: 'result', eventType: 'double' }
        ],
        actionTimes: [undefined, undefined]
      }
    ])
  })

  it('rebuilds plays scored elsewhere from their documents, and marks the game derived', function () {
    const setup = newSetup(TEAMS, {
      away: Array.from({ length: 9 }, (_, i) => ({
        userId: userIdOfGumbo(7000 + i),
        gumboId: 7000 + i,
        shortName: `A${i}`
      })),
      home: Array.from({ length: 9 }, (_, i) => ({
        userId: userIdOfGumbo(8000 + i),
        gumboId: 8000 + i,
        shortName: `H${i}`
      }))
    })
    // A TeamStation document whose record cannot be replayed still lists
    // every runner, with Gumbo's bases or the numbers older ones stored.
    const documents = (teamStation: boolean): GumboPlay[] => {
      const doc = (
        atBatIndex: number,
        batter: number,
        eventType: string,
        outs: number,
        runners: Array<{ id: number; end: string | number; isOut?: boolean }>,
        away = 0
      ): GumboPlay =>
        asGumboPlay({
          about: { atBatIndex, inning: 1, halfInning: 'top' },
          result: { eventType, awayScore: away, homeScore: 0 },
          count: { outs },
          matchup: { batter: { id: batter } },
          runners: runners.map(runner => ({
            details: { runner: { id: runner.id } },
            movement: { end: runner.end, isOut: runner.isOut ?? false }
          })),
          ...(teamStation ? { teamStation: { version: 1 } } : {})
        })
      return [
        doc(0, 7000, 'single', 0, [{ id: 7000, end: '1B' }]),
        doc(1, 7001, 'double', 0, [
          { id: 7000, end: '3B' },
          { id: 7001, end: 2 }
        ]),
        doc(3, 7002, 'field_out', 1, [{ id: 7002, end: '1B', isOut: true }], 1)
      ]
    }
    const context = {
      gamePk: 'g1',
      teams: TEAMS,
      setup,
      rules: BASEBALL_GAME_RULES
    }
    const plays = documents(true)
    const replayed = replayPlays({ plays, currentPlay: null }, context)
    const state = replayed.state
    expect(replayed.derived).equals(3)
    expect(state.meta.derived).equals(true)
    expect(state.liveData.linescore.outs).equals(1)
    expect(state.liveData.linescore.teams.away.runs).equals(1)
    expect(state.liveData.linescore.offense.first).equals(null)
    expect(state.liveData.linescore.offense.second!.id).equals(7001)
    expect(state.liveData.linescore.offense.third!.id).equals(7000)
    expect(state.liveData.linescore.offense.batter!.id).equals(7003)
    expect(state.liveData.plays.currentPlay!.about.atBatIndex).equals(4)

    // An imported game gives the score, the outs and the next batter, and
    // leaves the bases for the scorer to set.
    const imported = replayPlays(
      { plays: documents(false), currentPlay: null },
      context
    ).state.liveData.linescore
    expect([imported.outs, imported.teams.away.runs]).deep.equals([1, 1])
    const offense = imported.offense
    expect([offense.first, offense.second, offense.third]).deep.equals([
      null,
      null,
      null
    ])
    expect(imported.offense.batter!.id).equals(7003)
    // Who batted in those plays has appeared, though their detail is lost.
    expect(
      appearedIn(
        replayPlays({ plays: documents(false), currentPlay: null }, context)
          .state
      )
    ).includes(7002)
    // A runner of such a play too, whose base is left for the scorer.
    const [first, ...rest] = documents(false)
    const running = {
      ...first,
      runners: [
        {
          ...first.runners![0],
          details: { ...first.runners![0].details, runner: { id: 7004 } }
        }
      ]
    } as unknown as GumboPlay
    expect(
      appearedIn(
        replayPlays({ plays: [running, ...rest], currentPlay: null }, context)
          .state
      )
    ).includes(7004)
    // Its credited fielders by their team, and somebody off the setup by now.
    const credited = {
      ...first,
      matchup: { ...first.matchup, batter: { id: 9001 } },
      credits: [
        { teamId: TEAMS.home.id, creditUserId: 7005, credit: 'f_assist' },
        { teamId: TEAMS.away.id, creditUserId: 7006, credit: 'r_rbi' }
      ]
    } as unknown as GumboPlay
    const appeared = appearedBySide(
      replayPlays({ plays: [credited, ...rest], currentPlay: null }, context)
        .state
    )
    expect([...appeared.away]).includes(9001)
    expect([...appeared.away]).includes(7006)
    expect([...appeared.home]).includes(7005)
    expect([...appeared.home]).not.includes(7006)
    // Fielders a runner's credits name, as a Gumbo document does.
    const fielded = {
      ...first,
      runners: [
        {
          ...first.runners![0],
          credits: [
            { player: { id: 8004 }, credit: 'f_assist' },
            { player: { id: 8005 }, credit: 'f_putout' },
            { player: { id: 'not a number' }, credit: 'f_putout' }
          ]
        }
      ]
    } as unknown as GumboPlay
    const inField = appearedBySide(
      replayPlays({ plays: [fielded, ...rest], currentPlay: null }, context)
        .state
    )
    expect([...inField.home]).includes.members([8004, 8005])
    expect([...inField.away]).not.includes(8004)
    // A credit names a side only by a team the game has, in the half played.
    const unnamed = {
      ...first,
      about: { ...first.about, halfInning: null },
      credits: [
        { teamId: TEAMS.away.id, creditUserId: 7007, credit: 'r_rbi' },
        { teamId: TEAMS.home.id, creditUserId: 8007, credit: 'f_assist' },
        { teamId: null, creditUserId: 7008, credit: 'f_assist' },
        { teamId: 'team-merged-away', creditUserId: 7009, credit: 'f_assist' }
      ]
    } as unknown as GumboPlay
    const sided = appearedBySide(
      replayPlays({ plays: [unnamed, ...rest], currentPlay: null }, context)
        .state
    )
    expect([...sided.away]).includes(7007)
    expect([...sided.home]).includes(8007)
    for (const id of [7008, 7009]) {
      expect([...sided.away]).not.includes(id)
      expect([...sided.home]).not.includes(id)
    }
    // A stored lineup change names nobody, once the game has a record or not.
    const change = {
      ...first,
      result: { ...first.result, eventType: 'defensive_switch' },
      matchup: { batter: { id: 9002 }, pitcher: { id: 9003 } },
      runners: [{ details: { runner: { id: 9004 } } }],
      credits: [
        { teamId: TEAMS.home.id, creditUserId: 9005, credit: 'f_assist' }
      ]
    } as unknown as GumboPlay
    const nobody = appearedIn(
      replayPlays({ plays: [change, ...rest], currentPlay: null }, context)
        .state
    )
    for (const id of [9002, 9003, 9004, 9005])
      expect([...nobody]).not.includes(id)

    // Scoring carries on from there with the lineup the first scored play kept.
    const next = score(state, [{ type: 'pitch', call: 'B' }])
    const carried = replayPlays({ plays, currentPlay: next.current }, context)
    expect(carried.derived).equals(3)
    expect(carried.state.liveData.linescore.balls).equals(1)
  })

  it('moves to the next half after an imported third out', function () {
    const setup = setupOf(game())
    const plays = [0, 1, 2].map(i =>
      asGumboPlay({
        about: {
          atBatIndex: i,
          inning: 1,
          halfInning: 'top',
          halfOuts: i === 2 ? 3 : undefined
        },
        result: { eventType: 'strikeout' },
        count: { outs: i + 1 }
      })
    )
    const replayed = replayPlays(
      { plays, currentPlay: null },
      { gamePk: 'g1', teams: TEAMS, setup, rules: BASEBALL_GAME_RULES }
    )
    expect(replayed.state.liveData.linescore.isTopInning).equals(false)
    const bottom = replayPlays(
      {
        plays: [
          ...plays,
          ...[3, 4, 5].map(i =>
            asGumboPlay({
              about: { atBatIndex: i, inning: 1, halfInning: 'bottom' },
              result: { eventType: 'strikeout' },
              count: { outs: i - 2 }
            })
          )
        ],
        currentPlay: null
      },
      { gamePk: 'g1', teams: TEAMS, setup, rules: BASEBALL_GAME_RULES }
    )
    expect(bottom.state.liveData.linescore.currentInning).equals(2)
  })

  it('stops at an action that no longer applies', function () {
    const scored = score(game(), [{ type: 'pitch', call: 'B' }])
    const broken = copyState(scored.current) as unknown as {
      teamStation: { actions: unknown[] }
    }
    broken.teamStation.actions.push({
      type: 'fieldingPlay',
      fielders: [F.SS],
      error: F.SS
    })
    const replayed = replayPlays(
      { plays: [], currentPlay: asCurrentPlay(broken) },
      context
    )
    expect(replayed.problems[0].message).equals(
      'No error is waiting to be charged'
    )
    expect(replayed.segments[0].actions).length(1)
  })

  it('ignores a record it cannot read', function () {
    expect(storedRecordOf(null)).equals(null)
    expect(storedRecordOf({})).equals(null)
    expect(storedRecordOf({ teamStation: { version: 2 } })).equals(null)
    expect(
      storedRecordOf({
        teamStation: {
          version: 1,
          setupBefore: setupOf(game()),
          actions: [{ type: 'nope' }]
        }
      })
    ).equals(null)
  })
})

describe('a replay in its parts (U4)', function () {
  type Args = Parameters<typeof replayPlays>
  type Call =
    | ['before', ...Parameters<NonNullable<Args[3]>>]
    | ['action', ...Parameters<NonNullable<Args[2]>>]

  /**
   * `replayPlays` as it was before it had parts, from the state it starts in:
   * every logged play in one loop, which its callers' callbacks watch.
   */
  function inOneLoop(
    stored: Args[0],
    context: Args[1],
    base: GameState,
    onAction: NonNullable<Args[2]>,
    beforeAction: NonNullable<Args[3]>
  ): Pick<ReturnType<typeof replayPlays>, 'state' | 'segments' | 'problems'> {
    const reopened = stored.currentPlay?.about.atBatIndex
    const plays = [
      ...stored.plays
        .filter(play => play.about.atBatIndex !== reopened)
        .sort((a, b) => a.about.atBatIndex - b.about.atBatIndex),
      ...(stored.currentPlay == null ? [] : [stored.currentPlay])
    ]
    let state = base
    const segments: ReturnType<typeof replayPlays>['segments'] = []
    const problems: ReturnType<typeof replayPlays>['problems'] = []
    for (const play of plays) {
      const record = recordOf(play, context.teams)
      if (record == null) continue
      const { atBatIndex } = play.about
      const kept: ScoringAction[] = []
      const times: Array<string | undefined> = []
      for (const [i, stored] of record.actions.entries()) {
        if (problems.length > 0) break
        const action = actionForReplay(record, state, stored)
        beforeAction(state, action)
        const before = state
        const applied = applyAction(copyGame(state), action, {
          inPlace: true,
          replay: true
        })
        if (applied.problems.length > 0) {
          problems.push(...applied.problems)
          break
        }
        state = applied.state
        kept.push(action)
        times.push(record.actionTimes?.[i])
        onAction(state, atBatIndex, record.actionTimes?.[i], action, before)
      }
      segments.push({
        atBatIndex,
        actions: kept,
        actionTimes: times,
        ...(record.playbackTimes == null
          ? {}
          : { playbackTimes: record.playbackTimes.slice(0, kept.length) })
      })
    }
    return { state, segments, problems }
  }

  /** A strike three dropped, then the batter's step to first, as saved before chains. */
  function droppedThirdStrike(): Args[0] {
    const actions: ScoringAction[] = [
      strike,
      strike,
      { type: 'result', eventType: 'strikeout' },
      { type: 'runnerMovement', runner: 1, to: '1B', reason: 'Advance' }
    ]
    const { current } = score(game(), [strike])
    const play = structuredClone(current) as unknown as {
      teamStation: { actions: unknown[]; liveScoring?: true }
    }
    play.teamStation.actions = actions
    delete play.teamStation.liveScoring
    return { plays: [], currentPlay: asCurrentPlay(play) }
  }

  it('applies what the whole replay does, and shows its callers the same', async function () {
    const broken = await finalGame()
    ;(
      broken.plays[4] as unknown as { teamStation: { actions: unknown[] } }
    ).teamStation.actions.splice(1, 0, {
      type: 'fieldingPlay',
      fielders: [9205],
      error: 9205
    })
    const timed = await finalGame()
    for (const play of timed.plays) {
      const record = (play as unknown as { teamStation: any }).teamStation
      record.playbackTimes = record.actions.map((_: unknown, i: number) =>
        new Date(i * 1000).toISOString()
      )
    }
    const games: Array<[string, Args[0], Args[1], number]> = [
      ['finished', await finalGame(), replayContext(), 0],
      ['in progress', await inProgressGame(), replayContext(), 0],
      ['imported first', await importedThenScoredGame(), replayContext(), 0],
      ['reopened', await importedThenReopenedGame(), replayContext(), 0],
      ['with playback times', timed, replayContext(), 0],
      ['an action no longer applies', broken, replayContext(), 1],
      [
        'an old dropped third strike',
        droppedThirdStrike(),
        {
          gamePk: 'g1',
          teams: TEAMS,
          setup: setupOf(game()),
          rules: BASEBALL_GAME_RULES
        },
        0
      ],
      ['nothing', { plays: [], currentPlay: null }, replayContext(), 0]
    ]
    for (const [name, stored, context, problems] of games) {
      const watch = (): {
        calls: Call[]
        onAction: NonNullable<Args[2]>
        beforeAction: NonNullable<Args[3]>
      } => {
        const calls: Call[] = []
        return {
          calls,
          onAction: (...given) => calls.push(['action', ...given]),
          beforeAction: (...given) => calls.push(['before', ...given])
        }
      }
      const now = watch()
      const whole = replayPlays(stored, context, now.onAction, now.beforeAction)
      const old = watch()
      const loop = inOneLoop(
        stored,
        context,
        whole.base,
        old.onAction,
        old.beforeAction
      )
      expect(
        {
          state: whole.state,
          segments: whole.segments,
          problems: whole.problems
        },
        name
      ).deep.equals(loop)
      expect(whole.problems.length, name).equals(problems)
      expect(now.calls.length, name).equals(old.calls.length)
      expect(now.calls, name).deep.equals(old.calls)
      for (const call of now.calls)
        expect(call.length, name).equals(call[0] === 'action' ? 6 : 3)

      // The parts, in a loop of their own.
      const { base, imported, logged } = replayStart(stored, context)
      expect(base, name).deep.equals(whole.base)
      expect(imported.length, name).equals(whole.derived)
      let state = base
      const segments: typeof whole.segments = []
      for (const play of logged) {
        const start = JSON.stringify(state)
        const replayed = replayPlay(state, play)
        expect(
          JSON.stringify(state) === start,
          'the game before a play is left as it was'
        ).equals(true)
        state = replayed.state
        segments.push(replayed.segment)
        if (replayed.problems.length > 0) {
          expect(replayed.problems, name).deep.equals(whole.problems)
          break
        }
      }
      expect(state, name).deep.equals(whole.state)
      expect(segments, name).deep.equals(
        whole.segments.slice(0, segments.length)
      )
      if (problems === 0)
        expect(segments.length, name).equals(whole.segments.length)
    }
    const { logged } = replayStart(games[6][1], games[6][2])
    const marked: ScoringAction[] = []
    replayPlay(
      replayStart(games[6][1], games[6][2]).base,
      logged[0],
      (_state, _index, _time, action) => marked.push(action)
    )
    expect(marked.at(-1)).have.property('legacyDroppedThirdStrike', true)
  })
})

describe('the line score from documents', function () {
  it('counts halves, hits and errors from completed plays', function () {
    const scored = score(game(), [
      { type: 'result', eventType: 'home_run' },
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' },
      { type: 'result', eventType: 'double' },
      { type: 'pitch', call: 'B' }
    ])
    const plays = withHalfOuts(scored.plays)
    const halves = halfOutcomes(plays)
    expect(halves).deep.equals([
      { inning: 1, half: 'top', awayScore: 1, homeScore: 0, outs: 3, runs: 1 },
      {
        inning: 1,
        half: 'bottom',
        awayScore: 1,
        homeScore: 0,
        outs: 0,
        runs: 0
      }
    ])
    const line = lineScore(plays, halves, 1, 0)
    expect(line.away).deep.equals({
      runs: [1],
      r: 1,
      h: 1,
      e: 0,
      bb: 0,
      k: 3,
      hr: 1,
      hbp: 0
    })
    expect(line.home).includes({ r: 0, h: 1 })
  })

  describe("Gumbo's innings and teams (U20)", function () {
    const walk: ScoringAction[] = [
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' }
    ]
    const strikeout: ScoringAction[] = [
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' }
    ]
    // Top 1st: two walks, then three strikeouts leave two on. Bottom 1st: a
    // home run, a single, three strikeouts.
    // Top 2nd: an override puts a runner on third, a home run, three
    // strikeouts.
    const actions: ScoringAction[] = [
      ...walk,
      ...walk,
      ...strikeout,
      ...strikeout,
      ...strikeout,
      { type: 'result', eventType: 'home_run' },
      { type: 'result', eventType: 'single' },
      ...strikeout,
      ...strikeout,
      ...strikeout,
      { type: 'gameFlow', kind: 'override', bases: [null, null, 1] },
      { type: 'result', eventType: 'home_run' },
      ...strikeout,
      ...strikeout,
      ...strikeout,
      // Opens the bottom of the 2nd, so the third strikeout is a completed play.
      { type: 'pitch', call: 'B' }
    ]
    const scored = (list = actions): GumboPlay[] =>
      withHalfOuts(score(game(), list).plays)
    const lineOf = (plays: GumboPlay[]): ReturnType<typeof lineScore> => {
      const last = plays[plays.length - 1]
      return lineScore(
        plays,
        halfOutcomes(plays),
        last.result.awayScore ?? null,
        last.result.homeScore ?? null
      )
    }

    it('sums its innings to the totals, beside the old fields unchanged', function () {
      const line = lineOf(scored())
      expect(line.away).deep.equals({
        runs: [0, 2],
        r: 2,
        h: 1,
        e: 0,
        bb: 2,
        k: 6,
        hr: 1,
        hbp: 0
      })
      expect(line.home).deep.equals({
        runs: [1],
        r: 1,
        h: 2,
        e: 0,
        bb: 0,
        k: 3,
        hr: 1,
        hbp: 0
      })
      expect(line.innings).deep.equals([
        {
          num: 1,
          ordinalNum: '1st',
          home: { runs: 1, hits: 2, errors: 0, leftOnBase: 1 },
          away: { runs: 0, hits: 0, errors: 0, leftOnBase: 2 }
        },
        {
          num: 2,
          ordinalNum: '2nd',
          // The bottom of the 2nd was never played: no runs, as MLB has it.
          home: { hits: 0, errors: 0, leftOnBase: 0 },
          away: { runs: 2, hits: 1, errors: 0, leftOnBase: null }
        }
      ])
      for (const which of ['away', 'home'] as const) {
        const sum = (key: 'runs' | 'hits' | 'errors'): number =>
          line.innings.reduce(
            (total, inning) => total + (inning[which][key] ?? 0),
            0
          )
        expect(sum('runs')).equals(line.teams[which].runs)
        expect(sum('hits')).equals(line.teams[which].hits)
        expect(sum('errors')).equals(line.teams[which].errors)
        expect(line.teams[which].runs).equals(line[which].r)
        expect(line.teams[which].hits).equals(line[which].h)
        expect(line.teams[which].errors).equals(line[which].e)
      }
      // A half with an override leaves the side's total unknown too.
      expect(line.teams).deep.equals({
        home: { runs: 1, hits: 2, errors: 0, leftOnBase: 1 },
        away: { runs: 2, hits: 1, errors: 0, leftOnBase: null }
      })
    })

    it("has the feed's keys and value types", function () {
      const feed = JSON.parse(
        readFileSync('src/common/gumbo/reference/feed776258.json', 'utf8')
      ) as {
        liveData: {
          linescore: {
            innings: Array<Record<string, unknown>>
            teams: Record<string, Record<string, unknown>>
          }
        }
      }
      const shape = (value: unknown): unknown =>
        value != null && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value)
                .map(([key, item]) => [key, shape(item)])
                .sort(([a], [b]) => String(a).localeCompare(String(b)))
            )
          : typeof value
      // The 1st inning alone, which has no override.
      const line = lineOf(
        scored([...actions.slice(0, 28), { type: 'pitch', call: 'B' }])
      )
      expect(line.innings).to.have.length(1)
      expect(shape(line.innings[0])).deep.equals(
        shape(feed.liveData.linescore.innings[0])
      )
      expect(shape(line.teams)).deep.equals(
        shape(feed.liveData.linescore.teams)
      )
    })

    it('counts runners left only on halves TeamStation scored whole', function () {
      const plays = scored()
      // The top of the 1st as an import sends it: no record.
      const imported = plays.map(play =>
        play.about.inning === 1 && play.about.halfInning === 'top'
          ? (({ teamStation: _, ...rest }) => rest)(play)
          : play
      )
      const line = lineOf(imported)
      expect(line.innings[0].away.leftOnBase).equals(null)
      expect(line.innings[0].home.leftOnBase).equals(1)
      expect(line.teams.away.leftOnBase).equals(null)
      // The unplayed bottom of the 2nd is unknown once any play is imported.
      expect(line.innings[1].home.leftOnBase).equals(null)
      expect(line.teams.home.leftOnBase).equals(null)
      expect(leftOnBase([])).equals(0)
    })

    // Imported plays as an import sends them: no record.
    const imported = (
      atBatIndex: number,
      eventType: string,
      about: { inning: number | null; halfInning: 'top' | 'bottom' | null },
      awayScore: number,
      homeScore: number
    ): GumboPlay =>
      asGumboPlay({
        about: { atBatIndex, ...about },
        result: { eventType, awayScore, homeScore },
        runners: []
      })

    it('has no innings and no runners left for a game with only its final score', function () {
      const plays = [
        imported(0, 'final_score', { inning: null, halfInning: null }, 18, 9)
      ]
      const line = lineScore(plays, halfOutcomes(plays), 18, 9)
      expect(line.innings).deep.equals([])
      expect(line.teams).deep.equals({
        home: { runs: 9, hits: null, errors: null, leftOnBase: null },
        away: { runs: 18, hits: null, errors: null, leftOnBase: null }
      })
      expect(line.away.runs).deep.equals([18])
      expect(line.home.runs).deep.equals([9])
    })

    it("keeps a partial game's totals from its score and its innings from the halves it has", function () {
      // Only the top of the 1st was recorded, and it scored 4 of 13.
      const top = { inning: 1, halfInning: 'top' as const }
      const plays = [
        imported(0, 'walk', top, 0, 0),
        imported(1, 'single', top, 4, 0),
        imported(2, 'strikeout', top, 4, 0)
      ]
      const line = lineScore(plays, halfOutcomes(plays), 13, 4)
      expect(line.teams.away.runs).equals(13)
      expect(line.teams.home.runs).equals(4)
      expect(line.innings).deep.equals([
        {
          num: 1,
          ordinalNum: '1st',
          home: { hits: 0, errors: 0, leftOnBase: null },
          away: { runs: 13, hits: 1, errors: 0, leftOnBase: null }
        }
      ])
      expect(line.teams.away.leftOnBase).equals(null)
      expect(line.teams.home.leftOnBase).equals(null)
    })

    it('names innings as MLB does', function () {
      expect(
        [1, 2, 3, 4, 9, 10, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)
      ).deep.equals([
        '1st',
        '2nd',
        '3rd',
        '4th',
        '9th',
        '10th',
        '11th',
        '12th',
        '13th',
        '21st',
        '22nd',
        '23rd',
        '101st',
        '111th'
      ])
    })
  })
})
