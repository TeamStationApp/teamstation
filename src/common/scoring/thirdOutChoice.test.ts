import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  after,
  closed,
  F,
  game,
  outs,
  runs,
  strikeout,
  walk
} from '../../test/scoringGames'
import type { ScoringAction } from './actions'
import type { GameState } from './state'

/**
 * A fielder's choice whose putout makes the third out files the batter's
 * runner row, safe at the base he was sent to, so the stats builder can read
 * the play.
 */

type Play = GameState['liveData']['plays']['allPlays'][number]

const choice: ScoringAction[] = [
  { type: 'ballInPlay', contact: 'swing', fielder: F.SS },
  { type: 'result', eventType: 'fielders_choice' }
]
const safe = (runner: number, to: '1B' | '2B' | '3B'): ScoringAction => ({
  type: 'runnerMovement',
  runner,
  to
})
const putOut = (
  runner: number,
  to: '1B' | '2B' | '3B',
  fielders: number[]
): ScoringAction => ({
  type: 'runnerMovement',
  runner,
  to,
  out: true,
  fielders
})
/** SS to 2B, the relay putout of `runner` at second. */
const relayAtSecond = (runner: number): ScoringAction => ({
  type: 'fieldingPlay',
  fielders: [F.SS, F['2B']],
  locations: [
    { x: 1, z: 2 },
    { x: 3, z: 4 }
  ],
  choiceCall: { runner, to: 2, putout: 1, location: { x: 3, z: 4 } }
})

/** Two out, runner 1 on first, batter 4 up. */
function twoOutRunnerOnFirst(): GameState {
  return strikeout(strikeout(walk(game())))
}
/** Two out, runner 1 on second and runner 2 on first, batter 5 up. */
function twoOutFirstAndSecond(): GameState {
  return strikeout(strikeout(walk(walk(game()))))
}
function lastPlay(state: GameState): Play {
  return state.liveData.plays.allPlays.at(-1)!
}
function rows(play: Play): Array<[number, number, number, boolean, string]> {
  return play.runners.map(row => [
    row.details.runner.id,
    row.movement.start,
    row.movement.end,
    row.movement.isOut,
    row.details.movementReason
  ])
}
function batterRows(play: Play): Play['runners'] {
  return play.runners.filter(
    row =>
      row.details.runner.id === play.matchup.batter.id &&
      row.movement.start === 0
  )
}
/** The half the closed play ended: bottom of the first, none out. */
function expectHalfEnded(state: GameState): void {
  expect(state.liveData.linescore.isTopInning).equals(false)
  expect(outs(state)).equals(0)
}

describe("a fielder's choice that makes the third out", function () {
  it('T1 files the batter safe at first after the putout at second', function () {
    const state = closed(
      after(
        twoOutRunnerOnFirst(),
        ...choice,
        safe(4, '1B'),
        putOut(1, '2B', [F.SS, F['2B']])
      )
    )
    const play = lastPlay(state)
    expect(rows(play)).deep.equals([
      [1, 1, 2, true, 'Out'],
      [4, 0, 1, false, "Fielder's Choice"]
    ])
    const batter = play.runners[1]
    expect(batter.movement.forced).equals(true)
    expect(batter.movement.runScored).equals(false)
    expect(batter.movement.outNumber).equals(undefined)
    expect(batter.details.rbi).equals(false)
    expect(batter.details.playIndex).equals(play.runners[0].details.playIndex)
    expect(
      batter.credits.map(credit => [credit.credit, credit.player?.id])
    ).deep.equals([['f_fielded_ball', F.SS]])
    expect(play.result.eventType).equals('force_out')
    expect(play.result.awayScore).equals(0)
    expect(runs(state)).equals(0)
    expectHalfEnded(state)
  })

  it('T2 files only the batter when another runner was also called safe', function () {
    const state = closed(
      after(
        twoOutFirstAndSecond(),
        ...choice,
        safe(5, '1B'),
        safe(1, '3B'),
        putOut(2, '2B', [F.SS, F['2B']])
      )
    )
    const play = lastPlay(state)
    expect(rows(play)).deep.equals([
      [2, 1, 2, true, 'Out'],
      [5, 0, 1, false, "Fielder's Choice"]
    ])
    expect(play.runners.some(row => row.details.runner.id === 1)).equals(false)
    expect(runs(state)).equals(0)
    expectHalfEnded(state)
  })

  it('T3 files the batter safe at first when the putout was the only call', function () {
    const state = closed(
      after(twoOutRunnerOnFirst(), ...choice, putOut(1, '2B', [F.SS, F['2B']]))
    )
    expect(rows(lastPlay(state))).deep.equals([
      [1, 1, 2, true, 'Out'],
      [4, 0, 1, false, "Fielder's Choice"]
    ])
    expectHalfEnded(state)
  })

  it('T4 files the batter at second when he took the extra base on the throw', function () {
    const state = closed(
      after(
        twoOutRunnerOnFirst(),
        ...choice,
        safe(4, '2B'),
        putOut(1, '3B', [F.SS, F['3B']])
      )
    )
    const play = lastPlay(state)
    expect(rows(play)).deep.equals([
      [1, 1, 3, true, 'Out'],
      [4, 0, 2, false, "Fielder's Choice"]
    ])
    expect(play.result.eventType).equals('fielders_choice_out')
    expectHalfEnded(state)
  })

  for (const order of ['batter first', 'relay first'] as const)
    it(`T5 files one batter row when the third out is a relay call (${order})`, function () {
      const calls =
        order === 'batter first'
          ? [safe(4, '1B'), relayAtSecond(1)]
          : [relayAtSecond(1), safe(4, '1B')]
      const state = closed(after(twoOutRunnerOnFirst(), ...choice, ...calls))
      const play = lastPlay(state)
      expect(rows(play)).deep.equals([
        [1, 1, 2, true, 'Out'],
        [4, 0, 1, false, "Fielder's Choice"]
      ])
      expect(batterRows(play)).length(1)
      expect(play.result.eventType).equals('force_out')
      expectHalfEnded(state)
    })

  it('T6 files no safe row for a batter put out for the third out', function () {
    const state = closed(
      after(
        twoOutRunnerOnFirst(),
        ...choice,
        safe(1, '2B'),
        putOut(4, '1B', [F.SS, F['1B']])
      )
    )
    const play = lastPlay(state)
    expect(rows(play)).deep.equals([[4, 0, 1, true, 'Out']])
    expect(play.runners.some(row => !row.movement.isOut)).equals(false)
    expectHalfEnded(state)
  })

  it('T7 leaves a choice with fewer than three out as the engine filed it', function () {
    const state = closed(
      after(
        strikeout(walk(game())),
        ...choice,
        safe(3, '1B'),
        putOut(1, '2B', [F.SS, F['2B']])
      )
    )
    const play = lastPlay(state)
    expect(rows(play)).deep.equals([
      [1, 1, 2, true, 'Out'],
      [3, 0, 1, false, "Fielder's Choice"]
    ])
    expect(play.runners[1].movement.forced).equals(true)
    expect(play.result.eventType).equals('force_out')
    expect(outs(state)).equals(2)
    expect(state.liveData.linescore.isTopInning).equals(true)
  })

  it('T8 adds no second batter row when the choice was resolved before a later third out', function () {
    const state = closed(
      after(
        twoOutRunnerOnFirst(),
        ...choice,
        safe(4, '1B'),
        safe(1, '2B'),
        putOut(1, '3B', [F.C, F['3B']])
      )
    )
    const play = lastPlay(state)
    expect(rows(play)).deep.equals([
      [1, 1, 2, false, "Fielder's Choice"],
      [4, 0, 1, false, "Fielder's Choice"],
      [1, 2, 3, true, 'Out']
    ])
    expect(batterRows(play)).length(1)
    expectHalfEnded(state)
  })

  it('T10 files the batter at first when he was sent home and a runner ahead is put out at home', function () {
    // Both sent home: the choice is applied with both waiting on a home
    // call. The runner's putout at home is the third out, so the batter's
    // never comes.
    const sent = after(
      twoOutRunnerOnFirst(),
      ...choice,
      { type: 'runnerMovement', runner: 1, to: 'home' },
      { type: 'runnerMovement', runner: 4, to: 'home' }
    )
    expect(sent.pending?.choiceApplied).equals(true)
    const state = closed(
      after(sent, {
        type: 'runnerMovement',
        runner: 1,
        to: 'home',
        out: true,
        fielders: [F.CF, F.C]
      })
    )
    const play = lastPlay(state)
    expect(rows(play)).deep.equals([
      [1, 1, 4, true, 'Out at home'],
      [4, 0, 1, false, "Fielder's Choice"]
    ])
    expect(batterRows(play)).length(1)
    expect(runs(state)).equals(0)
    expectHalfEnded(state)
  })

  it('T9 files the batter when the game ends on the third out with a runner unanswered', function () {
    const state = after(twoOutFirstAndSecond(), ...choice, relayAtSecond(2), {
      type: 'gameFlow',
      kind: 'endGame'
    })
    const play = lastPlay(state)
    expect(state.final).equals(true)
    expect(play.source.teamstation.partialResult).equals(true)
    expect(rows(play)).deep.equals([
      [2, 1, 2, true, 'Out'],
      [5, 0, 1, false, "Fielder's Choice"]
    ])
  })
})
