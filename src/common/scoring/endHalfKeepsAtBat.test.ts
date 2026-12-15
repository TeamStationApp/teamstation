import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  after,
  cornersBeforeSteals,
  runs,
  steal,
  stealsThenEndHalf,
  strike
} from '../../test/scoringGames'
import type { ScoringAction } from './actions'
import type { GameState } from './state'

/**
 * Ending a half by hand after a steal of home. The scoring screen's End half
 * keeps the at-bat, so the running play is filed with its runner rows and
 * the run is scored on a play. An older end of the half, which does not keep
 * the at-bat, still drops it and keeps the run, as those games were stored.
 */

type Play = GameState['liveData']['plays']['allPlays'][number]
const unmarkedEndHalf: ScoringAction = { type: 'gameFlow', kind: 'endHalf' }

const rows = (play: Play): unknown[] =>
  play.runners.map(row => [
    row.details.runner.id,
    row.movement.start,
    row.movement.end,
    row.movement.isOut,
    row.details.movementReason
  ])
const topHalf = (state: GameState): Play[] =>
  state.liveData.plays.allPlays.filter(
    play => play.about.inning === 1 && play.about.halfInning === 'top'
  )

describe('End half after a steal of home', function () {
  it('H1 files the running play with both steals and the run', function () {
    const before = cornersBeforeSteals()
    const filedBefore = before.liveData.plays.allPlays.length
    const state = stealsThenEndHalf()
    const plays = state.liveData.plays.allPlays
    expect(plays).length(filedBefore + 1)
    const running = plays.at(-1)!
    expect(running.about.halfInning).equals('top')
    expect(running.matchup.batter.id).equals(3)
    expect(rows(running)).deep.equals([
      [1, 3, 4, false, 'Steal'],
      [2, 1, 2, false, 'Steal']
    ])
    expect(running.result.awayScore).equals(1)
    expect(running.result.awayScore).equals(runs(state))
    // The bottom of the first begins with the run already on the line.
    expect(state.liveData.linescore.isTopInning).equals(false)
    const next = after(state, strike)
    expect(next.liveData.plays.currentPlay?.result.awayScore).equals(1)
  })

  it('H3 files the same play when no pitch came before the steals', function () {
    const filedBefore = cornersBeforeSteals().liveData.plays.allPlays.length
    const state = stealsThenEndHalf(undefined, false)
    const plays = state.liveData.plays.allPlays
    // Only the running play is added to the half.
    expect(plays).length(filedBefore + 1)
    expect(topHalf(state)).length(filedBefore + 1)
    const running = plays.at(-1)!
    expect(rows(running)).deep.equals([
      [1, 3, 4, false, 'Steal'],
      [2, 1, 2, false, 'Steal']
    ])
    expect(running.result.awayScore).equals(runs(state))
  })

  it('H4 an older end of the half drops the at-bat and keeps the run', function () {
    const before = cornersBeforeSteals()
    const state = stealsThenEndHalf(unmarkedEndHalf)
    // No play is filed for the at-bat: the plays are those before it.
    expect(
      state.liveData.plays.allPlays.map(play => play.about.atBatIndex)
    ).deep.equals(
      before.liveData.plays.allPlays.map(play => play.about.atBatIndex)
    )
    expect(state.liveData.plays.allPlays.at(-1)!.result.awayScore).equals(0)
    expect(runs(state)).equals(1)
    expect(state.liveData.linescore.isTopInning).equals(false)
  })

  it('keeps the steals when the half is ended between them and the next pitch', function () {
    const state = after(cornersBeforeSteals(), steal(1, 'home'), {
      type: 'gameFlow',
      kind: 'endHalf',
      keepAtBat: true
    })
    expect(rows(state.liveData.plays.allPlays.at(-1)!)).deep.equals([
      [1, 3, 4, false, 'Steal']
    ])
  })
})
